using System;
using System.IO;
using System.Windows.Forms;

namespace DahlRotatorSetup
{
    internal static class Program
    {
        private static bool HasArg(string[] args, string name)
        {
            foreach (string a in args)
                if (string.Equals(a, name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private static string GetArgValue(string[] args, string name)
        {
            string prefix = name + "=";
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    return a.Substring(prefix.Length);
                if (string.Equals(a, name, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    return args[i + 1];
            }
            return null;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = HasArg(args, "--silent") || HasArg(args, "/silent") || HasArg(args, "/S");
            bool uninstall = HasArg(args, "--uninstall") || HasArg(args, "/uninstall");
            string exeName = Path.GetFileName(Application.ExecutablePath);
            if (string.Equals(exeName, "uninstall.exe", StringComparison.OrdinalIgnoreCase)) uninstall = true;

            if (uninstall)
            {
                string dir = GetArgValue(args, "--dir");
                if (string.IsNullOrEmpty(dir)) dir = InstallerInfo.ReadInstallLocation();
                if (string.IsNullOrEmpty(dir) &&
                    string.Equals(exeName, "uninstall.exe", StringComparison.OrdinalIgnoreCase))
                    dir = Path.GetDirectoryName(Application.ExecutablePath);
                if (string.IsNullOrEmpty(dir))
                {
                    if (silent) return 2;
                    MessageBox.Show("Dahl Rotator installation was not found.", "Uninstall Dahl Rotator",
                        MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return 2;
                }
                if (silent)
                {
                    try
                    {
                        InstallerInfo.Uninstall(dir, null);
                        return 0;
                    }
                    catch { return 1; }
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new UninstallForm(dir));
                return 0;
            }

            string installDir = GetArgValue(args, "--dir");
            if (string.IsNullOrEmpty(installDir)) installDir = InstallerInfo.DefaultInstallDir;
            bool noShortcuts = HasArg(args, "--no-shortcuts");
            bool desktop = !noShortcuts && !HasArg(args, "--no-desktop");
            bool startMenu = !noShortcuts && !HasArg(args, "--no-start-menu");

            if (silent)
            {
                try
                {
                    InstallerInfo.Install(installDir, desktop, startMenu, null);
                    return 0;
                }
                catch { return 1; }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
            return 0;
        }
    }
}
