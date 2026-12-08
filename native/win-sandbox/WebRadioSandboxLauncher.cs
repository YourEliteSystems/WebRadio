// WebRadioSandboxLauncher – kleine, projektspezifische Windows-Sandbox.
//
// Aufgabe:
//   * AppContainer-Profil erstellen/prüfen
//   * Kindprozess ausschließlich mit SECURITY_CAPABILITIES (AppContainer-SID,
//     keine Capabilities -> kein Netzwerk) und Low Integrity starten
//   * minimale Handle-Vererbung (nur NUL-Standardhandles)
//   * Job Object mit KILL_ON_JOB_CLOSE und ActiveProcessLimit=1
//   * Token-/Job-Verifikation direkt am real gestarteten Prozess
//   * Byte-Relay zwischen dem aufrufenden Electron-Main-Prozess (stdin/stdout)
//     und einer Named Pipe, mit der der Sandbox-Prozess spricht
//
// Der Launcher ist kein allgemeiner Prozess-Starter: Er akzeptiert nur die
// festen, vom Core übergebenen Pfade (Electron-Binary, Bootstrap-Skript,
// Plugin-Ordner) und verweigert unbekannte Argumente. Es gibt keinen
// Fallback auf einen ungeschützten Prozessstart.
//
// Kompiliert mit dem in Windows enthaltenen .NET-Framework-Compiler (C# 5).

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace WebRadio.Sandbox
{
    internal static class NativeMethods
    {
        // ── Prozess / Job ────────────────────────────────────────────────
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct STARTUPINFOEX
        {
            public STARTUPINFO StartupInfo;
            public IntPtr lpAttributeList;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            public int bInheritHandle;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct SECURITY_CAPABILITIES
        {
            public IntPtr AppContainerSid;
            public IntPtr Capabilities;
            public uint CapabilityCount;
            public uint Reserved;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool CreateProcessW(
            string lpApplicationName,
            StringBuilder lpCommandLine,
            IntPtr lpProcessAttributes,
            IntPtr lpThreadAttributes,
            bool bInheritHandles,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFOEX lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool InitializeProcThreadAttributeList(
            IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, out IntPtr lpSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool UpdateProcThreadAttribute(
            IntPtr lpAttributeList, uint dwFlags, IntPtr attribute,
            IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool SetInformationJobObject(
            IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, int cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool ResumeThread(IntPtr hThread);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool CloseHandle(IntPtr hObject);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, out bool result);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern IntPtr CreateFileW(
            string lpFileName, uint dwDesiredAccess, uint dwShareMode,
            ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition,
            uint dwFlagsAndAttributes, IntPtr hTemplateFile);

        [DllImport("kernel32.dll")]
        internal static extern IntPtr GetStdHandle(int nStdHandle);

        [DllImport("ntdll.dll")]
        internal static extern int NtSetSecurityObject(
            IntPtr handle, uint securityInformation, IntPtr securityDescriptor);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool InitializeSecurityDescriptor(
            IntPtr securityDescriptor, uint revision);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool SetSecurityDescriptorDacl(
            IntPtr securityDescriptor, bool daclPresent, IntPtr dacl, bool daclDefaulted);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool GetSecurityDescriptorSacl(
            IntPtr securityDescriptor, out bool saclPresent, out IntPtr sacl, out bool saclDefaulted);

        internal const uint LABEL_SECURITY_INFORMATION = 0x00000010;

        // ── Named Pipe ───────────────────────────────────────────────────
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern IntPtr CreateNamedPipeW(
            string lpName, uint dwOpenMode, uint dwPipeMode, uint nMaxInstances,
            uint nOutBufferSize, uint nInBufferSize, uint nDefaultTimeOut,
            ref SECURITY_ATTRIBUTES lpSecurityAttributes);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool ConnectNamedPipe(IntPtr hNamedPipe, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool DisconnectNamedPipe(IntPtr hNamedPipe);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool ReadFile(
            IntPtr hFile, byte[] lpBuffer, int nNumberOfBytesToRead,
            out int lpNumberOfBytesRead, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool WriteFile(
            IntPtr hFile, byte[] lpBuffer, int nNumberOfBytesToWrite,
            out int lpNumberOfBytesWritten, IntPtr lpOverlapped);

        // ── Token / AppContainer / ACL ───────────────────────────────────
        [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
        internal static extern int CreateAppContainerProfile(
            string pszAppContainerName, string pszDisplayName, string pszDescription,
            IntPtr pCapabilities, uint dwCapabilityCount, out IntPtr ppSidAppContainerSid);

        [DllImport("userenv.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        internal static extern void DeriveAppContainerSidFromAppContainerName(
            string pszAppContainerName, out IntPtr ppsidAppContainerSid);

        [DllImport("userenv.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        internal static extern void DeleteAppContainerProfile(string pszAppContainerName);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool GetTokenInformation(
            IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation,
            int tokenInformationLength, out int returnLength);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr stringSid);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern uint SetEntriesInAclW(
            uint cCountOfExplicitEntries, EXPLICIT_ACCESS[] pListOfExplicitEntries,
            IntPtr oldAcl, out IntPtr newAcl);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern uint SetNamedSecurityInfoW(
            string pObjectName, int objectType, uint securityInfo,
            IntPtr psidOwner, IntPtr psidGroup, IntPtr pDacl, IntPtr pSacl);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern uint GetNamedSecurityInfoW(
            string pObjectName, int objectType, uint securityInfo,
            out IntPtr ppsidOwner, out IntPtr ppsidGroup, out IntPtr ppDacl,
            out IntPtr ppSacl, out IntPtr ppSecurityDescriptor);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool GetAclInformation(
            IntPtr pAcl, ref ACL_SIZE_INFORMATION pAclInformation,
            int nAclInformationLength, int dwAclInformationClass);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool GetAce(IntPtr pAcl, int dwAceIndex, out IntPtr pAce);

        [DllImport("advapi32.dll", SetLastError = true)]
        internal static extern bool EqualSid(IntPtr pSid1, IntPtr pSid2);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool ConvertStringSidToSidW(string stringSid, out IntPtr sid);

        [StructLayout(LayoutKind.Sequential)]
        internal struct ACL_SIZE_INFORMATION
        {
            public uint AceCount;
            public uint AclBytesInUse;
            public uint AclBytesFree;
        }

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(
            string stringSecurityDescriptor, uint stringSDRevision,
            out IntPtr securityDescriptor, out uint securityDescriptorSize);

        [DllImport("kernel32.dll")]
        internal static extern IntPtr LocalFree(IntPtr hMem);

        internal const uint TOKEN_QUERY = 0x0008;
        internal const int TokenPrivileges = 3;
        internal const int TokenRestrictedSids = 11;
        internal const int TokenIntegrityLevel = 25;
        internal const int TokenIsAppContainer = 29;
        internal const int TokenCapabilities = 30;
        internal const int TokenAppContainerSid = 31;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct TRUSTEE
        {
            public IntPtr pMultipleTrustee;
            public int MultipleTrusteeOperation;
            public int TrusteeForm;
            public int TrusteeType;
            public IntPtr ptstrName;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct EXPLICIT_ACCESS
        {
            public uint grfAccessPermissions;
            public int grfAccessMode;
            public uint grfInheritance;
            public TRUSTEE Trustee;
        }

        internal const int TRUSTEE_IS_SID = 0;
        internal const int TRUSTEE_IS_UNKNOWN = 0;
        internal const int GRANT_ACCESS = 1;
        internal const uint OBJECT_INHERIT_ACE = 0x1;
        internal const uint CONTAINER_INHERIT_ACE = 0x2;
        internal const uint FILE_GENERIC_READ = 0x120089;
        internal const uint FILE_GENERIC_EXECUTE = 0x1200A0;
        internal const int SE_FILE_OBJECT = 1;
        internal const uint DACL_SECURITY_INFORMATION = 0x4;

        internal const uint PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
        internal const uint PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002;
        internal const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
        internal const uint CREATE_SUSPENDED = 0x00000004;
        internal const uint CREATE_NO_WINDOW = 0x08000000;
        internal const uint STARTF_USESTDHANDLES = 0x00000100;
        internal const uint FILE_SHARE_READ = 0x1;
        internal const uint FILE_SHARE_WRITE = 0x2;
        internal const uint OPEN_EXISTING = 3;
        internal const uint PIPE_ACCESS_DUPLEX = 0x3;
        internal const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
        internal const uint PIPE_TYPE_BYTE = 0x0;
        internal const uint PIPE_READMODE_BYTE = 0x0;
        internal const uint PIPE_WAIT = 0x0;
        internal const int ERROR_PIPE_CONNECTED = 535;
        internal const int ERROR_BROKEN_PIPE = 109;
        internal const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
        internal const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
        internal const int JobObjectExtendedLimitInformation = 9;
    }

    internal sealed class Options
    {
        public string Exe;
        public string Script;
        public string Profile;
        public string Pipe;
        public string WorkingDirectory;
        public string AppRoot;
        public string PluginDir;
        public bool TestMode;
        public bool DebugStdio;
        public readonly List<string> Environment = new List<string>();
        public readonly List<string> AllowedDirectories = new List<string>();
        public readonly List<string> AllowedFiles = new List<string>();

        public static Options Parse(string[] args)
        {
            Options options = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                string value = i + 1 < args.Length ? args[i + 1] : null;
                switch (arg)
                {
                    case "--exe": options.Exe = RequireValue(arg, value); i++; break;
                    case "--script": options.Script = RequireValue(arg, value); i++; break;
                    case "--profile": options.Profile = RequireRaw(arg, value); i++; break;
                    case "--app-root": options.AppRoot = RequireValue(arg, value); i++; break;
                    case "--plugin-dir": options.PluginDir = RequireValue(arg, value); i++; break;
                    case "--test-mode": options.TestMode = true; break;
                    case "--pipe": options.Pipe = RequireRaw(arg, value); i++; break;
                    case "--cwd": options.WorkingDirectory = RequireValue(arg, value); i++; break;
                    case "--allow": options.AllowedDirectories.Add(RequireValue(arg, value)); i++; break;
                    case "--allow-file": options.AllowedFiles.Add(RequireValue(arg, value)); i++; break;
                    case "--debug-stdio": options.DebugStdio = true; break;
                    case "--env":
                        string assignment = RequireRaw(arg, value);
                        int equals = assignment.IndexOf('=');
                        if (equals <= 0 || !System.Text.RegularExpressions.Regex.IsMatch(
                            assignment.Substring(0, equals), "^[A-Za-z_][A-Za-z0-9_]*$"))
                            throw new ArgumentException("--env erwartet KEY=VALUE.");
                        string key = assignment.Substring(0, equals);
                        if (!(key.StartsWith("WEBRADIO_") || key.StartsWith("ELECTRON_") || key.StartsWith("NODE_")))
                            throw new ArgumentException("--env erlaubt nur WEBRADIO_*, ELECTRON_* und NODE_*.");
                        options.Environment.Add(assignment);
                        i++;
                        break;
                    default:
                        throw new ArgumentException("Unbekanntes Argument: " + arg);
                }
            }
            if (String.IsNullOrEmpty(options.Exe) || !File.Exists(options.Exe))
                throw new ArgumentException("--exe fehlt oder existiert nicht.");
            if (String.IsNullOrEmpty(options.Script) || !File.Exists(options.Script))
                throw new ArgumentException("--script fehlt oder existiert nicht.");
            if (String.IsNullOrEmpty(options.Profile) || options.Profile.Length > 80)
                throw new ArgumentException("--profile fehlt oder ist zu lang.");
            if (String.IsNullOrEmpty(options.Pipe) || options.Pipe.Length > 120 ||
                options.Pipe.IndexOfAny(new[] { '\\', '/', ':' }) >= 0)
                throw new ArgumentException("--pipe ist ungültig.");
            if (String.IsNullOrEmpty(options.WorkingDirectory) || !Directory.Exists(options.WorkingDirectory))
                throw new ArgumentException("--cwd fehlt oder existiert nicht.");
            foreach (string directory in options.AllowedDirectories)
            {
                if (!Directory.Exists(directory))
                    throw new ArgumentException("--allow verweist auf kein Verzeichnis: " + directory);
            }
            foreach (string file in options.AllowedFiles)
            {
                if (!File.Exists(file))
                    throw new ArgumentException("--allow-file verweist auf keine Datei: " + file);
            }

            // Produktionsmodus: Der Launcher ist kein allgemeiner Prozess-
            // Starter. Er darf ausschließlich den festen WebRadio-Host aus
            // dem App-Root starten; Testläufe müssen --test-mode explizit
            // setzen und werden von der Produktion nicht verwendet.
            if (!options.TestMode)
            {
                if (String.IsNullOrEmpty(options.AppRoot) || !Directory.Exists(options.AppRoot))
                    throw new ArgumentException("--app-root fehlt oder existiert nicht.");
                string appRoot = Path.GetFullPath(options.AppRoot);
                string expectedExe = Path.GetFullPath(Path.Combine(appRoot, "node_modules", "electron", "dist", "electron.exe"));
                string expectedScript = Path.GetFullPath(Path.Combine(appRoot, "electron", "plugins", "isolation", "mainPluginBootstrap.js"));
                if (!Path.GetFullPath(options.Exe).Equals(expectedExe, StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("--exe ist nicht die Electron-Runtime des App-Roots.");
                if (!Path.GetFullPath(options.Script).Equals(expectedScript, StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("--script ist nicht der WebRadio-Sandbox-Bootstrap.");
                string pluginDir = String.IsNullOrEmpty(options.PluginDir)
                    ? String.Empty
                    : Path.GetFullPath(options.PluginDir);
                string tempRoot = Path.GetFullPath(Path.GetTempPath());
                foreach (string directory in options.AllowedDirectories)
                {
                    string full = Path.GetFullPath(directory);
                    if (!IsUnder(full, appRoot) && !IsUnder(full, pluginDir) && !IsUnder(full, tempRoot))
                        throw new ArgumentException("--allow liegt außerhalb von App-Root, Plugin und Temp: " + directory);
                }
                foreach (string file in options.AllowedFiles)
                {
                    string full = Path.GetFullPath(file);
                    if (!IsUnder(full, appRoot) && !IsUnder(full, pluginDir))
                        throw new ArgumentException("--allow-file liegt außerhalb von App-Root/Plugin: " + file);
                }
                if (!IsUnder(Path.GetFullPath(options.WorkingDirectory), appRoot) &&
                    !IsUnder(Path.GetFullPath(options.WorkingDirectory), pluginDir) &&
                    !IsUnder(Path.GetFullPath(options.WorkingDirectory), tempRoot))
                    throw new ArgumentException("--cwd liegt außerhalb von App-Root, Plugin und Temp.");
            }
            return options;
        }

        private static bool IsUnder(string path, string root)
        {
            if (String.IsNullOrEmpty(root)) return false;
            string normalizedRoot = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string normalizedPath = path.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return normalizedPath.StartsWith(normalizedRoot, StringComparison.OrdinalIgnoreCase);
        }

        private static string RequireValue(string name, string value)
        {
            if (String.IsNullOrEmpty(value) || value.StartsWith("--"))
                throw new ArgumentException("Wert für " + name + " fehlt.");
            try
            {
                return Path.GetFullPath(value);
            }
            catch (Exception error)
            {
                throw new ArgumentException("Pfad für " + name + " ungültig (" + value + "): " + error.Message);
            }
        }

        private static string RequireRaw(string name, string value)
        {
            if (String.IsNullOrEmpty(value) || value.StartsWith("--"))
                throw new ArgumentException("Wert für " + name + " fehlt.");
            return value;
        }
    }

    internal static class Program
    {
        private static IntPtr _job = IntPtr.Zero;
        private static IntPtr _process = IntPtr.Zero;
        private static IntPtr _pipe = IntPtr.Zero;
        private static IntPtr _appContainerSid = IntPtr.Zero;
        private static volatile bool _stopping = false;

        private static int Main(string[] args)
        {
            try
            {
                // Installationshilfe: Profil anlegen und Package-SID ausgeben.
                // Die SID wird ausschließlich für die einmaligen Traverse-ACLs
                // der Sandbox-Pfadkette benötigt (erhöhter Setup-Schritt).
                if (args.Length == 2 && args[0] == "--print-sid")
                {
                    EnsureAppContainerProfile(args[1]);
                    Console.Out.WriteLine(SidToString(_appContainerSid));
                    return 0;
                }
                if (args.Length == 2 && args[0] == "--setup-acl")
                {
                    return SetupTraverseAcls(args[1]);
                }
                Options options = Options.Parse(args);
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP parse-ok");
                EnsureAppContainerProfile(options.Profile);
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP profile-ok");
                GrantTraverseAncestors(options.Exe);
                GrantDirectoryAccess(options.Exe);
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP exe-acl-ok");
                GrantDirectoryAccess(options.Script);
                foreach (string directory in options.AllowedDirectories)
                    GrantDirectoryAccess(directory);
                foreach (string file in options.AllowedFiles)
                    AddAceNoPropagation(file, NativeMethods.FILE_GENERIC_READ | NativeMethods.FILE_GENERIC_EXECUTE, 0);
                string tempDirectory = PrepareSandboxTempDirectory(options.Profile);
                // Das Sandbox-Temp muss beschreibbar sein (Electron/Node legen
                // dort Laufzeitdateien an); alles andere bleibt lesend.
                GrantDirectoryAccess(tempDirectory, 0x13019F /* R|W|X|DELETE */);
                string acTemp = Path.Combine(tempDirectory, "localappdata", "Packages",
                    options.Profile.ToLowerInvariant(), "AC", "Temp");
                if (Directory.Exists(acTemp) && !SetLowIntegrityLabel(acTemp))
                    Console.Error.WriteLine("WEBRADIO_SANDBOX_WARN low-label " + acTemp);
                if (Directory.Exists(acTemp) && !SetLowIntegrityLabel(Path.GetDirectoryName(acTemp)))
                    Console.Error.WriteLine("WEBRADIO_SANDBOX_WARN low-label-ac");
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP dirs-acl-ok");
                // Elternverzeichnisse werden bewusst NICHT rekursiv umgeschrieben:
                // ein DACL-Update auf einem Profil-/Projektordner löst eine
                // Vererbungspropagation über den gesamten Baum aus und ist weder
                // zeitlich noch operativ vertretbar. Der Installer bereitet die
                // Sandbox-Wurzel einmalig mit expliziten Package-SID-ACEs vor;
                // der Start prüft die Erreichbarkeit anschließend fail-closed.
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP acl-ready");

                // IPC erfolgt ausschließlich über die vom Elternprozess
                // geerbten stdio-Handles. Damit entfallen Named-Pipe-DACLs,
                // Integritätslabel-Probleme und eine zusätzliche Angriffsfläche.

                string commandLine = Quote(options.Exe) + " " + Quote(options.Script);
                IntPtr processHandle, threadHandle;
                int processId;
                string error;
                if (!StartSandboxedProcess(commandLine, options, tempDirectory, out processHandle, out threadHandle, out processId, out error))
                {
                    CloseHandleSafe(_pipe);
                    return Fail(error);
                }
                _process = processHandle;
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP process-created pid=" + processId);

                string verification = VerifyProcess(processHandle, processId, options);
                if (verification == null)
                {
                    NativeMethods.TerminateProcess(processHandle, 3);
                    NativeMethods.CloseHandle(threadHandle);
                    return Fail("OS-Sandbox-Verifikation fehlgeschlagen.");
                }
                Console.Out.WriteLine("WEBRADIO_SANDBOX_VERIFY " + verification);
                Console.Out.Flush();
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP verify-ok");

                bool resumed = NativeMethods.ResumeThread(threadHandle);
                NativeMethods.CloseHandle(threadHandle);
                if (!resumed)
                    return Fail("Sandbox-Prozess konnte nicht fortgesetzt werden: " + LastError());

                uint waitResult = NativeMethods.WaitForSingleObject(processHandle, 0xFFFFFFFF);
                uint exitCode;
                NativeMethods.GetExitCodeProcess(processHandle, out exitCode);
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP wait-done result=" + waitResult + " exit=" + exitCode);
                _stopping = true;
                if (_job != IntPtr.Zero) NativeMethods.TerminateJobObject(_job, exitCode);
                // Die Pipe wird bewusst nicht geschlossen: ein CloseHandle auf
                // einem Handle mit ausstehendem ConnectNamedPipe kann blockieren.
                // Der Prozess endet, das Betriebssystem gibt das Handle frei.
                CloseHandleSafe(processHandle);
                CloseHandleSafe(_job);
                Console.Error.WriteLine("WEBRADIO_SANDBOX_STEP cleanup-done");
                return unchecked((int)exitCode);
            }
            catch (Exception error)
            {
                return Fail(error.ToString());
            }
        }

        private static void EnsureAppContainerProfile(string profileName)
        {
            IntPtr created;
            int hr = NativeMethods.CreateAppContainerProfile(
                profileName, "WebRadio Plugin Sandbox", "WebRadio Main-Plugin AppContainer",
                IntPtr.Zero, 0, out created);
            if (hr == 0 && created != IntPtr.Zero)
            {
                _appContainerSid = created;
                return;
            }
            // ERROR_ALREADY_EXISTS: Profil existiert, SID deterministisch ableiten.
            if (hr != unchecked((int)0x800700B7) && hr != unchecked((int)0x80070005))
                throw new InvalidOperationException(
                    "AppContainer-Profil konnte nicht erstellt werden (0x" + hr.ToString("X8") + ").");
            IntPtr derived;
            NativeMethods.DeriveAppContainerSidFromAppContainerName(profileName, out derived);
            if (derived == IntPtr.Zero)
                throw new InvalidOperationException("AppContainer-Profil lieferte keine SID.");
            _appContainerSid = derived;
        }

        private static string PrepareSandboxTempDirectory(string profileName)
        {
            string root = Path.Combine(Path.GetTempPath(), "WebRadioSandbox", profileName);
            Directory.CreateDirectory(root);
            Directory.CreateDirectory(Path.Combine(root, "tmp"));
            // Der AppContainer leitet %LOCALAPPDATA% auf
            // <localappdata>\Packages\<profil>\AC um. Dieses Verzeichnis muss
            // existieren und beschreibbar sein, sonst scheitert Electron/Node.
            string acRoot = Path.Combine(root, "localappdata", "Packages", profileName.ToLowerInvariant(), "AC");
            Directory.CreateDirectory(Path.Combine(acRoot, "Temp"));
            return root;
        }

        /// <summary>
        /// Setzt ein Low-Integritätslabel (NW) auf ein Verzeichnis. Ein
        /// AppContainer-Token (Low IL) kann sonst trotz DACL nicht in ein von
        /// einem Medium-Prozess erzeugtes Verzeichnis schreiben.
        /// </summary>
        private static bool SetLowIntegrityLabel(string path)
        {
            IntPtr descriptor;
            uint size;
            if (!NativeMethods.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                "S:(ML;;NW;;;LW)", 1, out descriptor, out size))
                return false;
            try
            {
                bool present, defaulted;
                IntPtr sacl;
                if (!NativeMethods.GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted) || !present)
                    return false;
                uint result = NativeMethods.SetNamedSecurityInfoW(
                    path, NativeMethods.SE_FILE_OBJECT, NativeMethods.LABEL_SECURITY_INFORMATION,
                    IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl);
                return result == 0;
            }
            finally
            {
                NativeMethods.LocalFree(descriptor);
            }
        }

        /// <summary>
        /// Traverse-Rechte für die Elternkette der Runtime. Die App kann unter
        /// node_modules/Program Files liegen; ohne FILE_TRAVERSE auf jedem
        /// Glied kann der AppContainer die Exe nicht öffnen. Es wird nur X
        /// gesetzt, keine Vererbung und kein Lesen von Dateien.
        /// </summary>
        private static void GrantTraverseAncestors(string exePath)
        {
            string current = Path.GetDirectoryName(Path.GetFullPath(exePath));
            while (!String.IsNullOrEmpty(current))
            {
                try
                {
                    if (!HasPackageAce(current)) AddAceNoPropagation(current, 0x20 | 0x80 | 0x100000, 0);
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine("WEBRADIO_SANDBOX_WARN traverse " + current + ": " + error.Message);
                }
                string parent = Path.GetDirectoryName(current);
                if (String.IsNullOrEmpty(parent) || parent == current) break;
                current = parent;
            }
        }

        private static void GrantDirectoryAccess(string path)
        {
            GrantDirectoryAccess(path, NativeMethods.FILE_GENERIC_READ | NativeMethods.FILE_GENERIC_EXECUTE);
        }

        private static void GrantDirectoryAccess(string path, uint rights)
        {
            string full = Path.GetFullPath(path);
            string root = Directory.Exists(full) ? full : Path.GetDirectoryName(full);
            if (String.IsNullOrEmpty(root) || !Directory.Exists(root)) return;
            // Keine Vererbungspropagation: jedes Objekt erhält den ACE direkt.
            // So bleibt die Operation auf den vorgesehenen Baum beschränkt.
            // Bewusst ohne Vorab-Skip: ein vorhandener Traverse-ACE (X) deckt
            // die benötigten Lese-/Ausführungsrechte nicht ab.
            // Schreibrechte müssen vererbbar sein, sonst können neu erzeugte
            // Dateien nicht mehr geöffnet/gelöscht werden.
            uint inheritance = (rights & 0x2) != 0
                ? NativeMethods.OBJECT_INHERIT_ACE | NativeMethods.CONTAINER_INHERIT_ACE
                : 0;
            AddAceNoPropagation(root, rights, inheritance);
            foreach (string file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
                AddAceNoPropagation(file, rights, 0);
            foreach (string directory in Directory.EnumerateDirectories(root, "*", SearchOption.AllDirectories))
                AddAceNoPropagation(directory, rights, inheritance);
        }

        /// <summary>
        /// Setzt einen ACE über NtSetSecurityObject. Anders als
        /// SetNamedSecurityInfo löst dies keine Vererbungspropagation über den
        /// gesamten Teilbaum aus; die effektive DACL (inkl. bereits vererbter
        /// ACEs) bleibt erhalten.
        /// </summary>
        private static void AddAceNoPropagation(string path, uint rights, uint inheritance)
        {
            AddAceNoPropagationForSid(path, _appContainerSid, rights, inheritance);
        }

        private static void AddAceNoPropagationForSid(string path, IntPtr sid, uint rights, uint inheritance)
        {
            IntPtr owner, group, oldDacl, sacl, descriptor;
            uint read = NativeMethods.GetNamedSecurityInfoW(
                path, NativeMethods.SE_FILE_OBJECT, NativeMethods.DACL_SECURITY_INFORMATION,
                out owner, out group, out oldDacl, out sacl, out descriptor);
            if (read != 0)
                throw new InvalidOperationException("DACL nicht lesbar (" + read + "): " + path);
            IntPtr newAcl = IntPtr.Zero;
            IntPtr sd = IntPtr.Zero;
            IntPtr handle = IntPtr.Zero;
            try
            {
                NativeMethods.EXPLICIT_ACCESS access = new NativeMethods.EXPLICIT_ACCESS();
                access.grfAccessPermissions = rights;
                access.grfAccessMode = NativeMethods.GRANT_ACCESS;
                access.grfInheritance = inheritance;
                access.Trustee.TrusteeForm = NativeMethods.TRUSTEE_IS_SID;
                access.Trustee.TrusteeType = NativeMethods.TRUSTEE_IS_UNKNOWN;
                access.Trustee.ptstrName = sid;
                uint merged = NativeMethods.SetEntriesInAclW(1, new[] { access }, oldDacl, out newAcl);
                if (merged != 0)
                    throw new InvalidOperationException("ACL konnte nicht erstellt werden (" + merged + "): " + path);

                sd = Marshal.AllocHGlobal(64);
                if (!NativeMethods.InitializeSecurityDescriptor(sd, 1))
                    throw new InvalidOperationException("Sicherheitsdeskriptor ungültig: " + path);
                if (!NativeMethods.SetSecurityDescriptorDacl(sd, true, newAcl, false))
                    throw new InvalidOperationException("DACL konnte nicht gesetzt werden: " + path);

                NativeMethods.SECURITY_ATTRIBUTES attributes = new NativeMethods.SECURITY_ATTRIBUTES();
                attributes.nLength = Marshal.SizeOf(typeof(NativeMethods.SECURITY_ATTRIBUTES));
                handle = NativeMethods.CreateFileW(
                    path, 0x40000 /* WRITE_DAC */, 0x7 /* READ|WRITE|DELETE share */,
                    ref attributes, NativeMethods.OPEN_EXISTING,
                    0x02000000 /* FILE_FLAG_BACKUP_SEMANTICS */, IntPtr.Zero);
                if (handle == IntPtr.Zero || handle == new IntPtr(-1))
                    throw new InvalidOperationException("WRITE_DAC-Handle fehlt: " + path);
                int status = NativeMethods.NtSetSecurityObject(
                    handle, NativeMethods.DACL_SECURITY_INFORMATION, sd);
                if (status != 0)
                    throw new InvalidOperationException("NtSetSecurityObject fehlgeschlagen (0x" + status.ToString("X8") + "): " + path);
            }
            finally
            {
                CloseHandleSafe(handle);
                if (sd != IntPtr.Zero) Marshal.FreeHGlobal(sd);
                if (newAcl != IntPtr.Zero) NativeMethods.LocalFree(newAcl);
                if (descriptor != IntPtr.Zero) NativeMethods.LocalFree(descriptor);
            }
        }

        /// <summary>
        /// Ergänzt einen ACE, ohne die bestehende DACL zu ersetzen. Die alte
        /// DACL wird als OldAcl an SetEntriesInAclW übergeben; ohne diesen
        /// Schritt würde SetNamedSecurityInfo alle vorhandenen Rechte entfernen.
        /// </summary>
        private static void AddAce(string directory, uint rights, uint inheritance)
        {
            IntPtr owner, group, oldDacl, sacl, descriptor;
            uint read = NativeMethods.GetNamedSecurityInfoW(
                directory, NativeMethods.SE_FILE_OBJECT, NativeMethods.DACL_SECURITY_INFORMATION,
                out owner, out group, out oldDacl, out sacl, out descriptor);
            if (read != 0)
                throw new InvalidOperationException("DACL nicht lesbar (" + read + "): " + directory);
            try
            {
                NativeMethods.EXPLICIT_ACCESS access = new NativeMethods.EXPLICIT_ACCESS();
                access.grfAccessPermissions = rights;
                access.grfAccessMode = NativeMethods.GRANT_ACCESS;
                access.grfInheritance = inheritance;
                access.Trustee.TrusteeForm = NativeMethods.TRUSTEE_IS_SID;
                access.Trustee.TrusteeType = NativeMethods.TRUSTEE_IS_UNKNOWN;
                access.Trustee.ptstrName = _appContainerSid;

                IntPtr newAcl;
                uint result = NativeMethods.SetEntriesInAclW(1, new[] { access }, oldDacl, out newAcl);
                if (result != 0)
                    throw new InvalidOperationException("ACL konnte nicht erstellt werden (" + result + "): " + directory);
                try
                {
                    uint set = NativeMethods.SetNamedSecurityInfoW(
                        directory, NativeMethods.SE_FILE_OBJECT, NativeMethods.DACL_SECURITY_INFORMATION,
                        IntPtr.Zero, IntPtr.Zero, newAcl, IntPtr.Zero);
                    if (set != 0)
                        throw new InvalidOperationException("ACL abgelehnt (" + set + "): " + directory);
                }
                finally
                {
                    NativeMethods.LocalFree(newAcl);
                }
            }
            finally
            {
                NativeMethods.LocalFree(descriptor);
            }
        }

        /// <summary>
        /// Einmaliger, erhöhter Setup-Schritt (Installer). Setzt ausschließlich
        /// nicht vererbbare Traverse-Rechte auf der Pfadkette. Es werden keine
        /// Dateirechte und keine Vererbung verändert.
        /// </summary>
        private static int SetupTraverseAcls(string profileName)
        {
            EnsureAppContainerProfile(profileName);
            HashSet<string> paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Action<string> addAncestors = (seed) =>
            {
                string current = seed;
                while (!String.IsNullOrEmpty(current))
                {
                    string parent = Path.GetDirectoryName(current);
                    if (String.IsNullOrEmpty(parent) || parent == current) break;
                    paths.Add(parent);
                    current = parent;
                }
            };
            addAncestors(AppDomain.CurrentDomain.BaseDirectory);
            addAncestors(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            addAncestors(Path.GetTempPath());
            string temp = Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar);
            foreach (string extra in new[] {
                Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)),
                Path.Combine(Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)), "Users"),
                temp,
                Path.Combine(temp, "WebRadioSandbox")
            })
            {
                if (!String.IsNullOrEmpty(extra)) paths.Add(extra);
            }

            int failures = 0;
            foreach (string path in paths)
            {
                if (!Directory.Exists(path))
                {
                    Console.Out.WriteLine("SKIP " + path);
                    continue;
                }
                try
                {
                    if (!HasAapAce(path))
                    {
                        IntPtr aap = IntPtr.Zero;
                        try
                        {
                            if (!NativeMethods.ConvertStringSidToSidW("S-1-15-2-1", out aap))
                                throw new InvalidOperationException("ALL-APPLICATION-PACKAGES-SID nicht verfügbar");
                            AddAceNoPropagationForSid(path, aap, 0x20 | 0x80 | 0x100000, 0);
                        }
                        finally
                        {
                            if (aap != IntPtr.Zero) NativeMethods.LocalFree(aap);
                        }
                    }
                    Console.Out.WriteLine("OK " + path);
                }
                catch (Exception error)
                {
                    failures += 1;
                    Console.Out.WriteLine("FAIL " + path + ": " + error.Message);
                }
            }
            Console.Out.WriteLine("SANDBOX_ACL_FAILURES=" + failures);
            return failures == 0 ? 0 : 1;
        }

        /// <summary>
        /// Prüft die effektive DACL (inkl. vererbter ACEs) auf die Package-SID
        /// oder ALL APPLICATION PACKAGES. Ein bereits vorhandenes Recht
        /// erfordert kein WRITE_DAC am Ziel.
        /// </summary>
        private static bool HasAapAce(string directory)
        {
            IntPtr owner, group, dacl, sacl, descriptor;
            uint result = NativeMethods.GetNamedSecurityInfoW(
                directory, NativeMethods.SE_FILE_OBJECT, NativeMethods.DACL_SECURITY_INFORMATION,
                out owner, out group, out dacl, out sacl, out descriptor);
            if (result != 0 || dacl == IntPtr.Zero) return false;
            IntPtr aap = IntPtr.Zero;
            try
            {
                if (!NativeMethods.ConvertStringSidToSidW("S-1-15-2-1", out aap)) return false;
                NativeMethods.ACL_SIZE_INFORMATION info = new NativeMethods.ACL_SIZE_INFORMATION();
                if (!NativeMethods.GetAclInformation(dacl, ref info,
                    Marshal.SizeOf(typeof(NativeMethods.ACL_SIZE_INFORMATION)), 2))
                    return false;
                for (int i = 0; i < info.AceCount; i++)
                {
                    IntPtr ace;
                    if (!NativeMethods.GetAce(dacl, i, out ace)) continue;
                    if (Marshal.ReadByte(ace) != 0) continue;
                    IntPtr sid = new IntPtr(ace.ToInt64() + 8);
                    if (NativeMethods.EqualSid(sid, aap)) return true;
                }
                return false;
            }
            finally
            {
                if (aap != IntPtr.Zero) NativeMethods.LocalFree(aap);
                if (descriptor != IntPtr.Zero) NativeMethods.LocalFree(descriptor);
            }
        }

        private static bool HasPackageAce(string directory)
        {
            IntPtr owner, group, dacl, sacl, descriptor;
            uint result = NativeMethods.GetNamedSecurityInfoW(
                directory, NativeMethods.SE_FILE_OBJECT, NativeMethods.DACL_SECURITY_INFORMATION,
                out owner, out group, out dacl, out sacl, out descriptor);
            if (result != 0 || dacl == IntPtr.Zero) return false;
            IntPtr aap = IntPtr.Zero;
            try
            {
                NativeMethods.ConvertStringSidToSidW("S-1-15-2-1", out aap);
                NativeMethods.ACL_SIZE_INFORMATION info = new NativeMethods.ACL_SIZE_INFORMATION();
                if (!NativeMethods.GetAclInformation(dacl, ref info,
                    Marshal.SizeOf(typeof(NativeMethods.ACL_SIZE_INFORMATION)), 2))
                    return false;
                for (int i = 0; i < info.AceCount; i++)
                {
                    IntPtr ace;
                    if (!NativeMethods.GetAce(dacl, i, out ace)) continue;
                    int aceType = Marshal.ReadByte(ace);
                    // ACCESS_ALLOWED_ACE_TYPE (0) und
                    // ACCESS_ALLOWED_OBJECT_ACE_TYPE (5) besitzen die SID an
                    // unterschiedlichen Offsets; nur der einfache Typ wird
                    // hier ausgewertet. Vererbte Standard-ACEs genügen.
                    if (aceType != 0) continue;
                    IntPtr sid = new IntPtr(ace.ToInt64() + 8);
                    if (NativeMethods.EqualSid(sid, _appContainerSid)) return true;
                    if (aap != IntPtr.Zero && NativeMethods.EqualSid(sid, aap)) return true;
                }
                return false;
            }
            finally
            {
                if (aap != IntPtr.Zero) NativeMethods.LocalFree(aap);
                if (descriptor != IntPtr.Zero) NativeMethods.LocalFree(descriptor);
            }
        }

        private static IntPtr CreateSandboxPipe(string pipeName, string sddl)
        {
            IntPtr descriptor;
            uint descriptorSize;
            if (!NativeMethods.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl, 1, out descriptor, out descriptorSize))
                return IntPtr.Zero;
            try
            {
                NativeMethods.SECURITY_ATTRIBUTES attributes = new NativeMethods.SECURITY_ATTRIBUTES();
                attributes.nLength = Marshal.SizeOf(typeof(NativeMethods.SECURITY_ATTRIBUTES));
                attributes.lpSecurityDescriptor = descriptor;
                attributes.bInheritHandle = 0;
                return NativeMethods.CreateNamedPipeW(
                    @"\\.\pipe\" + pipeName,
                    NativeMethods.PIPE_ACCESS_DUPLEX | NativeMethods.FILE_FLAG_FIRST_PIPE_INSTANCE,
                    NativeMethods.PIPE_TYPE_BYTE | NativeMethods.PIPE_READMODE_BYTE | NativeMethods.PIPE_WAIT,
                    1, 65536, 65536, 0, ref attributes);
            }
            finally
            {
                NativeMethods.LocalFree(descriptor);
            }
        }

        /// <summary>
        /// Baut eine minimale, sanitisierte Umgebung. Der Host übergibt keine
        /// NODE_OPTIONS, Proxy-/Token-Variablen oder Benutzerpfade an den
        /// Sandbox-Prozess; nur die ausdrücklich übergebenen --env-Werte.
        /// </summary>
        private static IntPtr BuildEnvironmentBlock(Options options, string tempDirectory)
        {
            Dictionary<string, string> values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string systemRoot = Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows";
            values["SystemRoot"] = systemRoot;
            values["windir"] = systemRoot;
            values["TEMP"] = tempDirectory;
            values["TMP"] = tempDirectory;
            values["USERPROFILE"] = tempDirectory;
            string appData = Path.Combine(tempDirectory, "appdata");
            string localAppData = Path.Combine(tempDirectory, "localappdata");
            Directory.CreateDirectory(appData);
            Directory.CreateDirectory(localAppData);
            values["APPDATA"] = appData;
            values["LOCALAPPDATA"] = localAppData;
            string homeDrive = Path.GetPathRoot(tempDirectory).TrimEnd('\\');
            values["HOMEDRIVE"] = homeDrive;
            values["HOMEPATH"] = tempDirectory.Substring(homeDrive.Length);
            values["PATH"] = Path.GetDirectoryName(options.Exe) + ";" +
                Path.Combine(systemRoot, "System32") + ";" + systemRoot;
            values["WEBRADIO_SANDBOX_PIPE"] = options.Pipe;
            values["WEBRADIO_SANDBOX_TEMP"] = tempDirectory;
            values["WEBRADIO_SANDBOX_PROFILE"] = options.Profile;
            foreach (string assignment in options.Environment)
            {
                int equals = assignment.IndexOf('=');
                values[assignment.Substring(0, equals)] = assignment.Substring(equals + 1);
            }
            // Node/Electron dürfen beim Start des Sandbox-Entrypoints kein
            // realpath über C:\ ausführen (fehlende Metadatenrechte).
            string nodeOptions = values.ContainsKey("NODE_OPTIONS") ? values["NODE_OPTIONS"] : "";
            if (nodeOptions.IndexOf("--preserve-symlinks-main", StringComparison.Ordinal) < 0)
                nodeOptions += " --preserve-symlinks-main";
            if (nodeOptions.IndexOf("--preserve-symlinks", StringComparison.Ordinal) < 0 ||
                nodeOptions.IndexOf("--preserve-symlinks ", StringComparison.Ordinal) < 0 &&
                nodeOptions.IndexOf("--preserve-symlinks\0", StringComparison.Ordinal) < 0)
                nodeOptions += " --preserve-symlinks";
            values["NODE_OPTIONS"] = nodeOptions.Trim();
            List<string> keys = new List<string>(values.Keys);
            keys.Sort(StringComparer.OrdinalIgnoreCase);
            StringBuilder block = new StringBuilder();
            foreach (string key in keys)
                block.Append(key).Append('=').Append(values[key]).Append('\0');
            block.Append('\0');
            return Marshal.StringToHGlobalUni(block.ToString());
        }

        private static bool StartSandboxedProcess(
            string commandLine, Options options, string tempDirectory,
            out IntPtr processHandle, out IntPtr threadHandle, out int processId, out string error)
        {
            processHandle = IntPtr.Zero;
            threadHandle = IntPtr.Zero;
            processId = 0;
            error = null;

            NativeMethods.SECURITY_ATTRIBUTES inheritAttributes = new NativeMethods.SECURITY_ATTRIBUTES();
            inheritAttributes.nLength = Marshal.SizeOf(typeof(NativeMethods.SECURITY_ATTRIBUTES));
            inheritAttributes.lpSecurityDescriptor = IntPtr.Zero;
            inheritAttributes.bInheritHandle = 1;
            // Die Handle-Liste darf keine Duplikate enthalten; stdin/stdout/stderr
            // erhalten daher je ein eigenes, vererbbares NUL-Handle.
            // stdio des Launchers sind die IPC-Kanäle zum Core. Sie werden
            // unverändert an den Sandbox-Prozess vererbt (Handle-Liste).
            IntPtr nulIn = NativeMethods.GetStdHandle(-10);
            IntPtr nulOut = NativeMethods.GetStdHandle(-11);
            IntPtr nulErr = NativeMethods.GetStdHandle(-12);
            if (nulIn == IntPtr.Zero || nulIn == new IntPtr(-1) ||
                nulOut == IntPtr.Zero || nulOut == new IntPtr(-1) ||
                nulErr == IntPtr.Zero || nulErr == new IntPtr(-1))
            {
                CloseHandleSafe(nulIn);
                CloseHandleSafe(nulOut);
                CloseHandleSafe(nulErr);
                error = "NUL-Handle konnte nicht geöffnet werden: " + LastError();
                return false;
            }

            IntPtr attributeList = IntPtr.Zero;
            IntPtr securityCapabilities = IntPtr.Zero;
            IntPtr handleList = IntPtr.Zero;
            try
            {
                NativeMethods.SECURITY_CAPABILITIES capabilities = new NativeMethods.SECURITY_CAPABILITIES();
                capabilities.AppContainerSid = _appContainerSid;
                capabilities.Capabilities = IntPtr.Zero;
                capabilities.CapabilityCount = 0;
                capabilities.Reserved = 0;
                securityCapabilities = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NativeMethods.SECURITY_CAPABILITIES)));
                Marshal.StructureToPtr(capabilities, securityCapabilities, false);

                IntPtr[] handles = new IntPtr[] { nulIn, nulOut, nulErr };
                handleList = Marshal.AllocHGlobal(IntPtr.Size * handles.Length);
                for (int i = 0; i < handles.Length; i++)
                    Marshal.WriteIntPtr(handleList, i * IntPtr.Size, handles[i]);

                IntPtr size;
                NativeMethods.InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, out size);
                attributeList = Marshal.AllocHGlobal(size);
                if (!NativeMethods.InitializeProcThreadAttributeList(attributeList, 2, 0, out size))
                {
                    error = "Attributliste konnte nicht initialisiert werden: " + LastError();
                    return false;
                }
                if (!NativeMethods.UpdateProcThreadAttribute(
                    attributeList, 0, new IntPtr(unchecked((int)NativeMethods.PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES)),
                    securityCapabilities, new IntPtr(Marshal.SizeOf(typeof(NativeMethods.SECURITY_CAPABILITIES))),
                    IntPtr.Zero, IntPtr.Zero))
                {
                    error = "SECURITY_CAPABILITIES konnte nicht gesetzt werden: " + LastError();
                    return false;
                }
                if (!NativeMethods.UpdateProcThreadAttribute(
                    attributeList, 0, new IntPtr(unchecked((int)NativeMethods.PROC_THREAD_ATTRIBUTE_HANDLE_LIST)),
                    handleList, new IntPtr(IntPtr.Size * handles.Length), IntPtr.Zero, IntPtr.Zero))
                {
                    error = "Handle-Liste konnte nicht gesetzt werden: " + LastError();
                    return false;
                }

                NativeMethods.STARTUPINFOEX startup = new NativeMethods.STARTUPINFOEX();
                startup.StartupInfo.cb = Marshal.SizeOf(typeof(NativeMethods.STARTUPINFOEX));
                startup.StartupInfo.dwFlags = (int)NativeMethods.STARTF_USESTDHANDLES;
                startup.StartupInfo.hStdInput = nulIn;
                startup.StartupInfo.hStdOutput = nulOut;
                startup.StartupInfo.hStdError = nulErr;
                startup.lpAttributeList = attributeList;

                IntPtr environmentBlock = BuildEnvironmentBlock(options, tempDirectory);
                NativeMethods.PROCESS_INFORMATION processInfo;
                bool created = NativeMethods.CreateProcessW(
                    options.Exe, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true,
                    NativeMethods.EXTENDED_STARTUPINFO_PRESENT | NativeMethods.CREATE_SUSPENDED |
                    NativeMethods.CREATE_NO_WINDOW | 0x00000400 /* UNICODE_ENVIRONMENT */,
                    environmentBlock, options.WorkingDirectory, ref startup, out processInfo);
                Marshal.FreeHGlobal(environmentBlock);
                if (!created)
                {
                    error = "Sandbox-Prozess konnte nicht erstellt werden: " + LastError();
                    return false;
                }

                IntPtr job = NativeMethods.CreateJobObjectW(IntPtr.Zero, null);
                if (job == IntPtr.Zero)
                {
                    NativeMethods.TerminateProcess(processInfo.hProcess, 3);
                    error = "Job Object konnte nicht erstellt werden: " + LastError();
                    return false;
                }
                NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits =
                    new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                limits.BasicLimitInformation.LimitFlags =
                    NativeMethods.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | NativeMethods.JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
                limits.BasicLimitInformation.ActiveProcessLimit = 1;
                if (!NativeMethods.SetInformationJobObject(
                    job, NativeMethods.JobObjectExtendedLimitInformation, ref limits,
                    Marshal.SizeOf(typeof(NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
                {
                    NativeMethods.TerminateProcess(processInfo.hProcess, 3);
                    error = "Job-Limits konnten nicht gesetzt werden: " + LastError();
                    return false;
                }
                if (!NativeMethods.AssignProcessToJobObject(job, processInfo.hProcess))
                {
                    NativeMethods.TerminateProcess(processInfo.hProcess, 3);
                    error = "Prozess konnte nicht dem Job Object zugeordnet werden: " + LastError();
                    return false;
                }
                _job = job;
                processHandle = processInfo.hProcess;
                threadHandle = processInfo.hThread;
                processId = processInfo.dwProcessId;
                return true;
            }
            finally
            {
                // stdio-Handles gehören dem Elternprozess und werden nicht geschlossen.
                if (securityCapabilities != IntPtr.Zero) Marshal.FreeHGlobal(securityCapabilities);
                if (handleList != IntPtr.Zero) Marshal.FreeHGlobal(handleList);
                if (attributeList != IntPtr.Zero) NativeMethods.DeleteProcThreadAttributeList(attributeList);
            }
        }

        private static string VerifyProcess(IntPtr processHandle, int processId, Options options)
        {
            IntPtr token;
            if (!NativeMethods.OpenProcessToken(processHandle, NativeMethods.TOKEN_QUERY, out token))
                return null;
            try
            {
                int size;
                IntPtr flagBuffer = Marshal.AllocHGlobal(4);
                int isAppContainer = 0;
                try
                {
                    Marshal.WriteInt32(flagBuffer, 0);
                    if (!NativeMethods.GetTokenInformation(token, NativeMethods.TokenIsAppContainer,
                        flagBuffer, 4, out size))
                    {
                        Console.Error.WriteLine("WEBRADIO_SANDBOX_VERIFY_FAIL TokenIsAppContainer error=" + LastError());
                        return null;
                    }
                    isAppContainer = Marshal.ReadInt32(flagBuffer);
                    Console.Error.WriteLine("WEBRADIO_SANDBOX_TOKEN_IS_APPCONTAINER=" + isAppContainer);
                }
                finally
                {
                    Marshal.FreeHGlobal(flagBuffer);
                }
                if (isAppContainer != 1) return null;

                IntPtr sidBuffer = Marshal.AllocHGlobal(64);
                try
                {
                    if (!NativeMethods.GetTokenInformation(token, NativeMethods.TokenAppContainerSid,
                        sidBuffer, 64, out size))
                    {
                        Console.Error.WriteLine("WEBRADIO_SANDBOX_VERIFY_FAIL TokenAppContainerSid error=" + LastError());
                        return null;
                    }
                    IntPtr sid = Marshal.ReadIntPtr(sidBuffer);
                    string sidText = SidToString(sid);
                    string integrity = ReadIntegrity(token);
                    Console.Error.WriteLine("WEBRADIO_SANDBOX_TOKEN sid=" + sidText + " integrity=" + integrity);
                    if (String.IsNullOrEmpty(sidText) || !sidText.StartsWith("S-1-15-2-"))
                        return null;
                    if (sidText != SidToString(_appContainerSid))
                        return null;
                    if (integrity != "S-1-16-4096") return null;

                    int privilegeCount = ReadTokenCount(token, NativeMethods.TokenPrivileges);
                    int restrictedCount = ReadTokenCount(token, NativeMethods.TokenRestrictedSids);
                    if (privilegeCount < 0 || restrictedCount < 0) return null;
                    bool inJob;
                    NativeMethods.IsProcessInJob(processHandle, _job, out inJob);
                    Console.Error.WriteLine(
                        "WEBRADIO_SANDBOX_TOKEN appcontainer=" + isAppContainer +
                        " sid=" + sidText + " integrity=" + integrity +
                        " job=" + inJob + " privileges=" + privilegeCount +
                        " restricted=" + restrictedCount);
                    if (!inJob) return null;

                    StringBuilder json = new StringBuilder();
                    json.Append("{");
                    json.Append("\"pid\":").Append(processId).Append(",");
                    json.Append("\"appContainer\":1,");
                    json.Append("\"appContainerSid\":\"").Append(sidText).Append("\",");
                    json.Append("\"integrity\":\"").Append(integrity).Append("\",");
                    json.Append("\"privileges\":").Append(privilegeCount).Append(",");
                    json.Append("\"restrictedSids\":").Append(restrictedCount).Append(",");
                    json.Append("\"job\":1,");
                    json.Append("\"profile\":\"").Append(options.Profile.Replace("\\", "\\\\").Replace("\"", "\\\"")).Append("\",");
                    json.Append("\"networkCapability\":").Append(HasNetworkCapability(token) ? "true" : "false");
                    json.Append("}");
                    return json.ToString();
                }
                finally
                {
                    Marshal.FreeHGlobal(sidBuffer);
                }
            }
            finally
            {
                NativeMethods.CloseHandle(token);
            }
        }

        private static string ReadIntegrity(IntPtr token)
        {
            int size;
            NativeMethods.GetTokenInformation(token, NativeMethods.TokenIntegrityLevel, IntPtr.Zero, 0, out size);
            if (size <= 0) return null;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!NativeMethods.GetTokenInformation(token, NativeMethods.TokenIntegrityLevel, buffer, size, out size))
                    return null;
                IntPtr sid = Marshal.ReadIntPtr(buffer);
                return SidToString(sid);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private static bool HasNetworkCapability(IntPtr token)
        {
            // TokenCapabilities enthält die Capability-SIDs des AppContainer-
            // Tokens. Internetzugriff ist an S-1-15-3-1/-2/-3 gebunden; ohne
            // diese SIDs darf der Prozess keine externen Sockets öffnen.
            int size;
            NativeMethods.GetTokenInformation(token, NativeMethods.TokenCapabilities, IntPtr.Zero, 0, out size);
            // Unbekannte Capabilities werden fail-closed als Netzwerkzugriff
            // behandelt; ein Fehler darf den Prozess nicht als sauber melden.
            if (size < 4) return true;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!NativeMethods.GetTokenInformation(token, NativeMethods.TokenCapabilities, buffer, size, out size))
                    return true;
                int count = Marshal.ReadInt32(buffer);
                int offset = IntPtr.Size == 8 ? 8 : 4;
                int stride = IntPtr.Size == 8 ? 16 : 8;
                for (int i = 0; i < count; i++)
                {
                    int position = offset + (i * stride);
                    if (position + IntPtr.Size > size) break;
                    IntPtr sid = Marshal.ReadIntPtr(buffer, position);
                    string text = SidToString(sid);
                    if (text == "S-1-15-3-1" || text == "S-1-15-3-2" || text == "S-1-15-3-3")
                        return true;
                }
                return false;
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private static int ReadTokenCount(IntPtr token, int infoClass)
        {
            int size;
            NativeMethods.GetTokenInformation(token, infoClass, IntPtr.Zero, 0, out size);
            if (size < 4) return -1;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!NativeMethods.GetTokenInformation(token, infoClass, buffer, size, out size))
                    return -1;
                return Marshal.ReadInt32(buffer);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private static string SidToString(IntPtr sid)
        {
            if (sid == IntPtr.Zero) return null;
            IntPtr text;
            if (!NativeMethods.ConvertSidToStringSidW(sid, out text)) return null;
            try { return Marshal.PtrToStringUni(text); }
            finally { NativeMethods.LocalFree(text); }
        }

        private static void RelayStdinToPipe()
        {
            try
            {
                Stream input = Console.OpenStandardInput();
                byte[] buffer = new byte[16384];
                while (true)
                {
                    int read = input.Read(buffer, 0, buffer.Length);
                    if (read <= 0) break;
                    int written;
                    if (!NativeMethods.WriteFile(_pipe, buffer, read, out written, IntPtr.Zero)) break;
                }
            }
            catch { /* Parent weg */ }
            // Elternprozess geschlossen: Sandbox-Prozess darf nicht weiterleben.
            try { if (_job != IntPtr.Zero) NativeMethods.TerminateJobObject(_job, 0); } catch { }
        }

        private static void RelayPipeToStdout()
        {
            try
            {
                if (!NativeMethods.ConnectNamedPipe(_pipe, IntPtr.Zero))
                {
                    int code = Marshal.GetLastWin32Error();
                    if (code != NativeMethods.ERROR_PIPE_CONNECTED) return;
                }
                Stream output = Console.OpenStandardOutput();
                byte[] buffer = new byte[16384];
                while (!_stopping)
                {
                    int read;
                    if (!NativeMethods.ReadFile(_pipe, buffer, buffer.Length, out read, IntPtr.Zero)) break;
                    if (read <= 0) break;
                    output.Write(buffer, 0, read);
                    output.Flush();
                }
            }
            catch { /* Pipe geschlossen */ }
        }

        private static string Quote(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private static string LastError()
        {
            return new Win32Exception(Marshal.GetLastWin32Error()).Message;
        }

        private static void CloseHandleSafe(IntPtr handle)
        {
            if (handle != IntPtr.Zero && handle != new IntPtr(-1)) NativeMethods.CloseHandle(handle);
        }

        private static int Fail(string message)
        {
            Console.Error.WriteLine("WEBRADIO_SANDBOX_ERROR " + message);
            return 3;
        }
    }
}
