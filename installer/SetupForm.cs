using System;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace DahlRotatorSetup
{
    internal sealed class SetupForm : Form
    {
        private Panel content;
        private Panel[] pages = new Panel[5];
        private Button btnBack;
        private Button btnNext;
        private Button btnCancel;
        private TextBox txtDir;
        private CheckBox chkDesktop;
        private CheckBox chkStartMenu;
        private CheckBox chkLaunch;
        private Label lblConfirm;
        private Label lblProgressStatus;
        private ProgressBar progress;

        private int step = 0;
        private bool installing = false;
        private string installedDir = "";
        private BackgroundWorker worker;

        private static readonly Color Ink = Color.FromArgb(20, 40, 60);
        private static readonly Color Muted = Color.FromArgb(90, 104, 120);
        private static readonly Color Accent = Color.FromArgb(13, 122, 140);

        public SetupForm()
        {
            Text = "Dahl Rotator Setup";
            ClientSize = new Size(640, 440);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.White;
            Font = new Font("Segoe UI", 9F);
            try { Icon = InstallerInfo.LoadAppIcon(new Size(32, 32)); }
            catch { }
            BuildLayout();
            ShowStep(0);
        }

        private Label Title(string text)
        {
            Label l = new Label();
            l.Text = text;
            l.Font = new Font("Segoe UI", 16F, FontStyle.Bold);
            l.ForeColor = Ink;
            l.AutoSize = true;
            l.Location = new Point(38, 30);
            return l;
        }

        private Label Body(string text, int x, int y, int w, int h)
        {
            Label l = new Label();
            l.Text = text;
            l.ForeColor = Muted;
            l.Location = new Point(x, y);
            l.Size = new Size(w, h);
            l.AutoSize = false;
            return l;
        }

        private void BuildLayout()
        {
            content = new Panel();
            content.Location = new Point(0, 0);
            content.Size = new Size(640, 384);
            content.BackColor = Color.White;

            Panel bottom = new Panel();
            bottom.Location = new Point(0, 384);
            bottom.Size = new Size(640, 56);
            bottom.BackColor = Color.FromArgb(245, 247, 250);

            Panel line = new Panel();
            line.Location = new Point(0, 0);
            line.Size = new Size(640, 1);
            line.BackColor = Color.FromArgb(215, 220, 226);
            bottom.Controls.Add(line);

            btnBack = new Button();
            btnBack.Text = "< Back";
            btnBack.Location = new Point(350, 13);
            btnBack.Size = new Size(84, 30);
            btnBack.Click += delegate { if (!installing && step > 0) ShowStep(step - 1); };

            btnNext = new Button();
            btnNext.Text = "Next >";
            btnNext.Location = new Point(442, 13);
            btnNext.Size = new Size(84, 30);
            btnNext.Click += OnNext;

            btnCancel = new Button();
            btnCancel.Text = "Cancel";
            btnCancel.Location = new Point(534, 13);
            btnCancel.Size = new Size(84, 30);
            btnCancel.Click += delegate { if (!installing) Close(); };

            bottom.Controls.Add(btnBack);
            bottom.Controls.Add(btnNext);
            bottom.Controls.Add(btnCancel);

            BuildWelcomePage();
            BuildOptionsPage();
            BuildConfirmPage();
            BuildProgressPage();
            BuildFinishPage();

            Controls.Add(content);
            Controls.Add(bottom);
        }

        private void AddPage(int index, Panel page)
        {
            page.Location = new Point(0, 0);
            page.Size = new Size(640, 384);
            page.BackColor = Color.White;
            page.Visible = false;
            pages[index] = page;
            content.Controls.Add(page);
        }

        private void BuildWelcomePage()
        {
            Panel p = new Panel();
            p.Controls.Add(Title("Welcome to Dahl Rotator Setup"));

            PictureBox pic = new PictureBox();
            try { pic.Image = InstallerInfo.LoadAppIcon(new Size(80, 80)).ToBitmap(); }
            catch { }
            pic.Location = new Point(38, 78);
            pic.Size = new Size(90, 90);
            pic.SizeMode = PictureBoxSizeMode.Zoom;
            p.Controls.Add(pic);

            Label body = Body(
                "This wizard installs Dahl Rotator, a local OpenAI-compatible key rotator, " +
                "together with the optional Dahl Harvester browser signup tool.\n\n" +
                "Setup will:\n" +
                "    - Copy the application files to your chosen folder\n" +
                "    - Create Start Menu shortcuts and optional Desktop shortcuts\n" +
                "    - Register an uninstaller in Windows Settings > Apps\n" +
                "    - Install an uninstall command inside the application folder\n\n" +
                "Missing dependencies (Node.js 20+, npm, patchright and Chromium) are " +
                "installed automatically on first launch.",
                148, 82, 450, 240);
            p.Controls.Add(body);

            p.Controls.Add(Body("Per-user installation - no administrator rights required by default.",
                38, 336, 560, 24));
            AddPage(0, p);
        }

        private void BuildOptionsPage()
        {
            Panel p = new Panel();
            p.Controls.Add(Title("Choose install location"));
            p.Controls.Add(Body("Setup will install Dahl Rotator into this folder.", 38, 74, 560, 22));

            txtDir = new TextBox();
            txtDir.Location = new Point(38, 104);
            txtDir.Size = new Size(462, 24);
            txtDir.Text = InstallerInfo.DefaultInstallDir;
            p.Controls.Add(txtDir);

            Button browse = new Button();
            browse.Text = "Browse...";
            browse.Location = new Point(510, 102);
            browse.Size = new Size(88, 28);
            browse.Click += delegate
            {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "Choose the Dahl Rotator installation folder";
                    dlg.ShowNewFolderButton = true;
                    if (Directory.Exists(txtDir.Text)) dlg.SelectedPath = txtDir.Text;
                    if (dlg.ShowDialog(this) == DialogResult.OK) txtDir.Text = dlg.SelectedPath;
                }
            };
            p.Controls.Add(browse);

            p.Controls.Add(Body(
                "Tip: the default folder is under your user profile, so no administrator rights are needed. " +
                "Choose another writable folder if you prefer.",
                38, 140, 560, 40));

            chkDesktop = new CheckBox();
            chkDesktop.Text = "Create Desktop shortcuts (Dahl Rotator and Dahl Harvester)";
            chkDesktop.Location = new Point(38, 200);
            chkDesktop.AutoSize = true;
            chkDesktop.Checked = true;
            p.Controls.Add(chkDesktop);

            chkStartMenu = new CheckBox();
            chkStartMenu.Text = "Create Start Menu folder \"Dahl Rotator\"";
            chkStartMenu.Location = new Point(38, 232);
            chkStartMenu.AutoSize = true;
            chkStartMenu.Checked = true;
            p.Controls.Add(chkStartMenu);

            p.Controls.Add(Body(
                "No keys, accounts or proxy files are bundled with this installer. " +
                "The first launch checks for missing dependencies and installs them into the application folder.",
                38, 282, 560, 50));
            AddPage(1, p);
        }

        private void BuildConfirmPage()
        {
            Panel p = new Panel();
            p.Controls.Add(Title("Ready to install Dahl Rotator"));
            lblConfirm = Body("", 38, 82, 560, 230);
            lblConfirm.ForeColor = Ink;
            p.Controls.Add(lblConfirm);
            p.Controls.Add(Body(
                "Click Install to begin. Existing keys, accounts or proxy files in the destination " +
                "folder are preserved.",
                38, 328, 560, 36));
            AddPage(2, p);
        }

        private void BuildProgressPage()
        {
            Panel p = new Panel();
            p.Controls.Add(Title("Installing Dahl Rotator"));
            lblProgressStatus = Body("Preparing installation...", 38, 96, 560, 40);
            lblProgressStatus.ForeColor = Ink;
            p.Controls.Add(lblProgressStatus);

            progress = new ProgressBar();
            progress.Location = new Point(38, 150);
            progress.Size = new Size(560, 24);
            progress.Minimum = 0;
            progress.Maximum = 100;
            progress.Style = ProgressBarStyle.Continuous;
            p.Controls.Add(progress);

            p.Controls.Add(Body("This may take a few moments.", 38, 190, 560, 24));
            AddPage(3, p);
        }

        private void BuildFinishPage()
        {
            Panel p = new Panel();
            p.Controls.Add(Title("Installation complete"));
            p.Controls.Add(Body(
                "Dahl Rotator has been installed successfully.\n\n" +
                "Start Menu shortcuts were added under \"Dahl Rotator\". You can remove the app later " +
                "from Settings > Apps > Installed apps or from the Uninstall shortcut.",
                38, 86, 560, 110));

            chkLaunch = new CheckBox();
            chkLaunch.Text = "Launch Dahl Rotator now";
            chkLaunch.Location = new Point(38, 232);
            chkLaunch.AutoSize = true;
            chkLaunch.Checked = true;
            p.Controls.Add(chkLaunch);

            p.Controls.Add(Body(
                "If the rotator is already running, launching will restart it from the installed folder.",
                38, 270, 560, 36));
            AddPage(4, p);
        }

        private void ShowStep(int n)
        {
            step = n;
            for (int i = 0; i < pages.Length; i++)
                if (pages[i] != null) pages[i].Visible = (i == n);

            btnBack.Visible = true;
            btnCancel.Visible = true;
            btnBack.Enabled = n > 0 && n < 3;
            btnNext.Enabled = true;
            btnCancel.Enabled = true;

            if (n == 0)
            {
                btnNext.Text = "Next >";
            }
            else if (n == 1)
            {
                btnNext.Text = "Next >";
            }
            else if (n == 2)
            {
                btnNext.Text = "Install";
                UpdateConfirmSummary();
            }
            else if (n == 3)
            {
                btnNext.Text = "Installing...";
                btnNext.Enabled = false;
                btnBack.Enabled = false;
                btnCancel.Enabled = false;
                progress.Value = 0;
            }
            else if (n == 4)
            {
                btnNext.Text = "Finish";
                btnBack.Enabled = false;
                btnCancel.Visible = false;
            }
        }

        private void UpdateConfirmSummary()
        {
            string s = "Installation folder:\n    " + txtDir.Text + "\n\n";
            s += "Shortcuts:\n";
            s += chkStartMenu.Checked
                ? "    - Start Menu folder \"Dahl Rotator\" (Rotator, Harvester, Uninstall)\n"
                : "    - Start Menu shortcuts: none\n";
            s += chkDesktop.Checked
                ? "    - Desktop shortcuts for Dahl Rotator and Dahl Harvester\n"
                : "    - Desktop shortcuts: none\n";
            s += "\nUninstall entry: Settings > Apps > Installed apps > Dahl Rotator\n\n";
            s += "Components:\n";
            s += "    - Dahl Rotator (OpenAI-compatible key pool on 127.0.0.1:8787)\n";
            s += "    - Dahl Harvester (optional browser signup tool)";
            lblConfirm.Text = s;
        }

        private bool ValidateOptions()
        {
            string dir = (txtDir.Text ?? "").Trim();
            if (dir.Length == 0)
            {
                MessageBox.Show(this, "Choose an installation folder.", "Dahl Rotator Setup",
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                return false;
            }
            try
            {
                dir = Path.GetFullPath(dir);
                string root = Path.GetPathRoot(dir);
                if (string.Equals(dir.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                {
                    MessageBox.Show(this, "Choose a folder inside a drive, not the drive root.",
                        "Dahl Rotator Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return false;
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "That installation folder is not valid:\n\n" + ex.Message,
                    "Dahl Rotator Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return false;
            }
            txtDir.Text = dir;
            installedDir = dir;
            return true;
        }

        private void OnNext(object sender, EventArgs e)
        {
            if (installing) return;
            if (step == 0)
            {
                ShowStep(1);
            }
            else if (step == 1)
            {
                if (ValidateOptions()) ShowStep(2);
            }
            else if (step == 2)
            {
                StartInstall();
            }
            else if (step == 4)
            {
                FinishSetup();
            }
        }

        private void StartInstall()
        {
            if (!ValidateOptions()) return;
            if (Directory.Exists(installedDir))
            {
                bool nonEmpty = false;
                try { nonEmpty = Directory.GetFileSystemEntries(installedDir).Length > 0; }
                catch { }
                if (nonEmpty && !File.Exists(Path.Combine(installedDir, InstallerInfo.MarkerFile)))
                {
                    DialogResult dr = MessageBox.Show(this,
                        "The selected folder is not empty and does not look like a previous Dahl Rotator installation.\n\n" +
                        "Install into it anyway?",
                        "Dahl Rotator Setup", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                    if (dr != DialogResult.Yes) return;
                }
            }

            installing = true;
            ShowStep(3);
            progress.Value = 0;
            lblProgressStatus.Text = "Preparing installation...";

            string dir = installedDir;
            bool desktop = chkDesktop.Checked;
            bool startMenu = chkStartMenu.Checked;

            BackgroundWorker bw = new BackgroundWorker();
            bw.WorkerReportsProgress = true;
            bw.DoWork += delegate(object s, DoWorkEventArgs e)
            {
                try
                {
                    InstallerInfo.Install(dir, desktop, startMenu, delegate(int pct, string msg)
                    {
                        bw.ReportProgress(Math.Max(0, Math.Min(100, pct)), msg);
                    });
                }
                catch (Exception ex)
                {
                    e.Result = ex;
                }
            };
            bw.ProgressChanged += delegate(object s, ProgressChangedEventArgs e)
            {
                progress.Value = Math.Max(0, Math.Min(100, e.ProgressPercentage));
                if (e.UserState != null) lblProgressStatus.Text = e.UserState.ToString();
            };
            bw.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs e)
            {
                installing = false;
                if (e.Result is Exception)
                {
                    Exception ex = (Exception)e.Result;
                    MessageBox.Show(this, "Installation failed:\n\n" + ex.Message, "Dahl Rotator Setup",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    ShowStep(1);
                    return;
                }
                progress.Value = 100;
                lblProgressStatus.Text = "Installation complete.";
                ShowStep(4);
            };
            worker = bw;
            bw.RunWorkerAsync();
        }

        private void FinishSetup()
        {
            bool launch = chkLaunch.Checked;
            if (launch)
            {
                try { InstallerInfo.LaunchRotator(installedDir); }
                catch (Exception ex)
                {
                    MessageBox.Show(this,
                        "Dahl Rotator was installed, but it could not be launched automatically:\n\n" + ex.Message,
                        "Dahl Rotator Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (installing && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }
    }
}
