using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

namespace DahlRotatorSetup
{
    internal static class InstallerInfo
    {
        public const string AppName = "Dahl Rotator";
        public const string Version = "1.0.0";
        public const string Publisher = "Dahl";
        public const string PayloadResource = "DahlRotator.payload.zip";
        public const string IconResource = "DahlRotator.icon.ico";
        public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DahlRotator";
        public const string MarkerFile = ".dahl-install";

        public static string DefaultInstallDir
        {
            get
            {
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return Path.Combine(Path.Combine(local, "Programs"), "Dahl Rotator");
            }
        }

        public static string PowerShellPath
        {
            get
            {
                return Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            }
        }

        public static Icon LoadAppIcon(Size size)
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream s = asm.GetManifestResourceStream(IconResource))
                {
                    if (s != null) return new Icon(s, size);
                }
            }
            catch { }
            try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { return SystemIcons.Application; }
        }

        public static void ExtractPayload(string destDir, Action<int, string> report)
        {
            Directory.CreateDirectory(destDir);
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream res = asm.GetManifestResourceStream(PayloadResource))
            {
                if (res == null) throw new InvalidOperationException("Installer payload is missing.");
                using (ZipArchive zip = new ZipArchive(res, ZipArchiveMode.Read))
                {
                    string fullDest = Path.GetFullPath(destDir);
                    if (!fullDest.EndsWith(Path.DirectorySeparatorChar.ToString())) fullDest += Path.DirectorySeparatorChar;
                    int total = zip.Entries.Count;
                    int index = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        index++;
                        string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        string outPath = Path.GetFullPath(Path.Combine(destDir, rel));
                        if (!outPath.StartsWith(fullDest, StringComparison.OrdinalIgnoreCase))
                            throw new IOException("Invalid payload entry: " + entry.FullName);
                        bool isDir = entry.FullName.EndsWith("/") || entry.FullName.EndsWith("\\");
                        if (isDir)
                        {
                            Directory.CreateDirectory(outPath);
                        }
                        else
                        {
                            string parent = Path.GetDirectoryName(outPath);
                            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                            using (Stream src = entry.Open())
                            using (FileStream dst = new FileStream(outPath, FileMode.Create, FileAccess.Write, FileShare.None))
                            {
                                src.CopyTo(dst);
                            }
                        }
                        if (report != null)
                        {
                            int pct = 5 + (int)(65.0 * index / Math.Max(1, total));
                            report(pct, "Copying " + entry.FullName);
                        }
                    }
                }
            }
        }

        private static void SetComProperty(object obj, string name, object value)
        {
            obj.GetType().InvokeMember(name, BindingFlags.SetProperty, null, obj, new object[] { value });
        }

        public static void CreateShortcut(string lnkPath, string targetPath, string arguments,
            string workingDir, string iconLocation, string description, int windowStyle)
        {
            string parent = Path.GetDirectoryName(lnkPath);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("WScript.Shell is not available.");
            object shell = Activator.CreateInstance(shellType);
            object shortcut = null;
            try
            {
                shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null,
                    shell, new object[] { lnkPath });
                SetComProperty(shortcut, "TargetPath", targetPath);
                SetComProperty(shortcut, "Arguments", arguments ?? "");
                SetComProperty(shortcut, "WorkingDirectory", workingDir ?? "");
                SetComProperty(shortcut, "Description", description ?? "");
                SetComProperty(shortcut, "WindowStyle", windowStyle);
                if (!string.IsNullOrEmpty(iconLocation)) SetComProperty(shortcut, "IconLocation", iconLocation);
                shortcut.GetType().InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                if (shortcut != null) Marshal.FinalReleaseComObject(shortcut);
                if (shell != null) Marshal.FinalReleaseComObject(shell);
            }
        }

        public static void CreateShortcuts(string installDir, bool desktop, bool startMenu, Action<int, string> report)
        {
            string iconFile = Path.Combine(installDir, @"assets\icon.ico");
            string uninstallExe = Path.Combine(installDir, "uninstall.exe");
            string iconLoc = (File.Exists(iconFile) ? iconFile : uninstallExe) + ",0";
            string ps = PowerShellPath;
            string rotScript = Path.Combine(installDir, "run-rotator.ps1");
            string harvScript = Path.Combine(installDir, @"harvest\run-harvest.ps1");
            string rotArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + rotScript + "\" -Restart";
            string harvArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + harvScript + "\" -Accounts";

            if (report != null) report(80, "Creating shortcuts...");
            if (desktop)
            {
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                CreateShortcut(Path.Combine(desktopDir, "Dahl Rotator.lnk"), ps, rotArgs, installDir,
                    iconLoc, "Start or restart the Dahl rotator", 1);
                CreateShortcut(Path.Combine(desktopDir, "Dahl Harvester.lnk"), ps, harvArgs, installDir,
                    iconLoc, "Open the Dahl key harvester", 1);
            }
            if (startMenu)
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string folder = Path.Combine(programs, "Dahl Rotator");
                CreateShortcut(Path.Combine(folder, "Dahl Rotator.lnk"), ps, rotArgs, installDir,
                    iconLoc, "Start or restart the Dahl rotator", 1);
                CreateShortcut(Path.Combine(folder, "Dahl Harvester.lnk"), ps, harvArgs, installDir,
                    iconLoc, "Open the Dahl key harvester", 1);
                CreateShortcut(Path.Combine(folder, "Uninstall Dahl Rotator.lnk"), uninstallExe, "",
                    installDir, iconLoc, "Uninstall Dahl Rotator", 1);
            }
        }

        public static void RemoveShortcuts()
        {
            try
            {
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                DeleteFileIfExists(Path.Combine(desktopDir, "Dahl Rotator.lnk"));
                DeleteFileIfExists(Path.Combine(desktopDir, "Dahl Harvester.lnk"));
            }
            catch { }
            try
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string folder = Path.Combine(programs, "Dahl Rotator");
                if (Directory.Exists(folder)) Directory.Delete(folder, true);
            }
            catch { }
        }

        private static void DeleteFileIfExists(string path)
        {
            for (int attempt = 0; attempt < 6; attempt++)
            {
                try
                {
                    if (!File.Exists(path)) return;
                    File.SetAttributes(path, FileAttributes.Normal);
                    File.Delete(path);
                    if (!File.Exists(path)) return;
                }
                catch { }
                System.Threading.Thread.Sleep(120);
            }
        }

        private static void StopInstalledProcesses(string installDir)
        {
            try
            {
                string fullDir = Path.GetFullPath(installDir).TrimEnd(Path.DirectorySeparatorChar);
                if (fullDir.Length <= 3) return;
                string ps = PowerShellPath;
                if (!File.Exists(ps)) return;
                string script =
                    "$d=$env:DAHL_UNINSTALL_DIR; $me=[int]$env:DAHL_UNINSTALL_PID; " +
                    "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | " +
                    "Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne $me -and " +
                    "(($_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [System.StringComparison]::OrdinalIgnoreCase)) -or " +
                    "($_.CommandLine -and $_.CommandLine.IndexOf($d, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)) } | " +
                    "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
                string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
                ProcessStartInfo psi = new ProcessStartInfo(ps,
                    "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand " + encoded);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.EnvironmentVariables["DAHL_UNINSTALL_DIR"] = fullDir;
                psi.EnvironmentVariables["DAHL_UNINSTALL_PID"] = Process.GetCurrentProcess().Id.ToString();
                Process p = Process.Start(psi);
                if (p != null) p.WaitForExit(5000);
            }
            catch { }
        }

        public static void RegisterUninstall(string installDir)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                if (key == null) throw new InvalidOperationException("Could not create uninstall registry entry.");
                string uninstallExe = Path.Combine(installDir, "uninstall.exe");
                key.SetValue("DisplayName", AppName);
                key.SetValue("DisplayVersion", Version);
                key.SetValue("Publisher", Publisher);
                key.SetValue("InstallLocation", installDir);
                key.SetValue("DisplayIcon", Path.Combine(installDir, @"assets\icon.ico"));
                key.SetValue("UninstallString", "\"" + uninstallExe + "\"");
                key.SetValue("QuietUninstallString", "\"" + uninstallExe + "\" --silent");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
                long size = 0;
                try
                {
                    foreach (string f in Directory.GetFiles(installDir, "*", SearchOption.AllDirectories))
                        size += new FileInfo(f).Length;
                }
                catch { }
                key.SetValue("EstimatedSize", (int)Math.Max(1, size / 1024), RegistryValueKind.DWord);
            }
        }

        public static void UnregisterUninstall()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); }
            catch { }
        }

        public static string ReadInstallLocation()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("InstallLocation");
                        if (v != null) return v.ToString();
                    }
                }
            }
            catch { }
            return null;
        }

        public static void Install(string installDir, bool desktop, bool startMenu, Action<int, string> report)
        {
            if (string.IsNullOrEmpty(installDir)) throw new ArgumentException("Install folder is empty.");
            installDir = Path.GetFullPath(installDir);
            if (report != null) report(0, "Preparing installation...");
            Directory.CreateDirectory(installDir);
            ExtractPayload(installDir, report);
            if (report != null) report(72, "Installing uninstaller...");
            string srcExe = Path.GetFullPath(Application.ExecutablePath);
            string uninstallExe = Path.GetFullPath(Path.Combine(installDir, "uninstall.exe"));
            if (!string.Equals(srcExe, uninstallExe, StringComparison.OrdinalIgnoreCase))
                File.Copy(srcExe, uninstallExe, true);
            File.WriteAllText(Path.Combine(installDir, MarkerFile), Version);
            CreateShortcuts(installDir, desktop, startMenu, report);
            if (report != null) report(94, "Registering uninstaller...");
            RegisterUninstall(installDir);
            if (report != null) report(100, "Installation complete.");
        }

        public static void LaunchRotator(string installDir)
        {
            string script = Path.Combine(installDir, "run-rotator.ps1");
            ProcessStartInfo psi = new ProcessStartInfo(PowerShellPath,
                "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\" -Restart");
            psi.WorkingDirectory = installDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);
        }

        public static void Uninstall(string installDir, Action<int, string> report)
        {
            if (report != null) report(0, "Removing shortcuts...");
            RemoveShortcuts();
            if (report != null) report(25, "Removing uninstall entry...");
            UnregisterUninstall();
            if (report != null) report(35, "Stopping installed processes...");
            StopInstalledProcesses(installDir);
            if (report != null) report(45, "Removing application files...");
            string fullDir = Path.GetFullPath(installDir);
            string currentExe = Path.GetFullPath(Application.ExecutablePath);
            string prefix = fullDir.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            bool selfInside = currentExe.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
            bool failed = false;
            if (Directory.Exists(fullDir))
            {
                try
                {
                    foreach (string file in Directory.GetFiles(fullDir, "*", SearchOption.AllDirectories))
                    {
                        if (selfInside && string.Equals(Path.GetFullPath(file), currentExe, StringComparison.OrdinalIgnoreCase))
                            continue;
                        try
                        {
                            File.SetAttributes(file, FileAttributes.Normal);
                            File.Delete(file);
                        }
                        catch { failed = true; }
                    }
                    string[] dirs = Directory.GetDirectories(fullDir, "*", SearchOption.AllDirectories);
                    Array.Sort(dirs, delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
                    foreach (string dir in dirs)
                    {
                        try { Directory.Delete(dir, true); }
                        catch { failed = true; }
                    }
                }
                catch { failed = true; }

                if (selfInside)
                {
                    string cmd = "/c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + fullDir + "\"";
                    ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", cmd);
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    try { Process.Start(psi); }
                    catch { failed = true; }
                }
                else
                {
                    try { Directory.Delete(fullDir, true); }
                    catch { failed = true; }
                }
            }
            if (report != null)
                report(100, failed ? "Uninstall complete (some files were scheduled for removal)." : "Uninstall complete.");
        }
    }
}
