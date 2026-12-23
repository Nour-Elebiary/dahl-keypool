using System;
using System.ComponentModel;
using System.Drawing;
using System.Windows.Forms;

namespace DahlRotatorSetup
{
    internal sealed class UninstallForm : Form
    {
        private readonly string installDir;
        private Button btnUninstall;
        private Button btnCancel;
        private Label lblStatus;
        private ProgressBar progress;
        private bool working = false;

        private static readonly Color Ink = Color.FromArgb(20, 40, 60);
        private static readonly Color Muted = Color.FromArgb(90, 104, 120);

        public UninstallForm(string installDir)
        {
            this.installDir = installDir;
            Text = "Uninstall Dahl Rotator";
            ClientSize = new Size(560, 330);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.White;
            Font = new Font("Segoe UI", 9F);
            try { Icon = InstallerInfo.LoadAppIcon(new Size(32, 32)); }
            catch { }

            Label title = new Label();
            title.Text = "Uninstall Dahl Rotator";
            title.Font = new Font("Segoe UI", 16F, FontStyle.Bold);
            title.ForeColor = Ink;
            title.AutoSize = true;
            title.Location = new Point(34, 28);
            Controls.Add(title);

            Label body = new Label();
            body.Text =
                "Remove Dahl Rotator and its shortcuts from this computer?\n\n" +
                "Installation folder:\n    " + installDir + "\n\n" +
                "Keys, accounts and proxy files stored inside the installation folder will also be removed.";
            body.ForeColor = Muted;
            body.Location = new Point(34, 76);
            body.Size = new Size(492, 100);
            body.AutoSize = false;
            Controls.Add(body);

            lblStatus = new Label();
            lblStatus.Text = "Click Uninstall to remove Dahl Rotator.";
            lblStatus.ForeColor = Ink;
            lblStatus.Location = new Point(34, 188);
            lblStatus.Size = new Size(492, 22);
            lblStatus.AutoSize = false;
            Controls.Add(lblStatus);

            progress = new ProgressBar();
            progress.Location = new Point(34, 216);
            progress.Size = new Size(492, 22);
            progress.Minimum = 0;
            progress.Maximum = 100;
            progress.Style = ProgressBarStyle.Continuous;
            Controls.Add(progress);

            btnUninstall = new Button();
            btnUninstall.Text = "Uninstall";
            btnUninstall.Location = new Point(338, 272);
            btnUninstall.Size = new Size(94, 30);
            btnUninstall.Click += OnUninstall;
            Controls.Add(btnUninstall);

            btnCancel = new Button();
            btnCancel.Text = "Cancel";
            btnCancel.Location = new Point(438, 272);
            btnCancel.Size = new Size(88, 30);
            btnCancel.Click += delegate { if (!working) Close(); };
            Controls.Add(btnCancel);
        }

        private void OnUninstall(object sender, EventArgs e)
        {
            if (working) return;
            DialogResult dr = MessageBox.Show(this,
                "Uninstall Dahl Rotator from:\n\n" + installDir + "\n\n" +
                "Shortcuts and files in the installation folder will be removed.",
                "Uninstall Dahl Rotator", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (dr != DialogResult.Yes) return;

            working = true;
            btnUninstall.Enabled = false;
            btnCancel.Enabled = false;
            progress.Value = 0;
            lblStatus.Text = "Removing Dahl Rotator...";

            BackgroundWorker bw = new BackgroundWorker();
            bw.WorkerReportsProgress = true;
            bw.DoWork += delegate(object s, DoWorkEventArgs args)
            {
                try
                {
                    InstallerInfo.Uninstall(installDir, delegate(int pct, string msg)
                    {
                        bw.ReportProgress(Math.Max(0, Math.Min(100, pct)), msg);
                    });
                }
                catch (Exception ex)
                {
                    args.Result = ex;
                }
            };
            bw.ProgressChanged += delegate(object s, ProgressChangedEventArgs args)
            {
                progress.Value = Math.Max(0, Math.Min(100, args.ProgressPercentage));
                if (args.UserState != null) lblStatus.Text = args.UserState.ToString();
            };
            bw.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs args)
            {
                working = false;
                if (args.Result is Exception)
                {
                    Exception ex = (Exception)args.Result;
                    MessageBox.Show(this, "Uninstall failed:\n\n" + ex.Message, "Uninstall Dahl Rotator",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    btnUninstall.Enabled = true;
                    btnCancel.Enabled = true;
                    return;
                }
                progress.Value = 100;
                lblStatus.Text = "Uninstall complete.";
                MessageBox.Show(this, "Dahl Rotator has been uninstalled.", "Uninstall Dahl Rotator",
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                Close();
            };
            bw.RunWorkerAsync();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (working && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }
    }
}
