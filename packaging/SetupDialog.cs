using System;
using System.Drawing;
using System.Windows.Forms;

// Setup's own window: one choice per run, then a result message unless a
// clean first install goes straight on to setup in the browser.
// Text is bilingual through TextFor, defined in Setup.cs.
internal static partial class Setup
{
    private static string ShortVersion(Version version)
    {
        if (version == null) return "";
        return version.Build >= 0 ? version.ToString(3) : version.ToString();
    }

    // Returns "install", "repair", "update", "remove", "retry" or null (cancel).
    // startup and launch are updated only when the main action is chosen.
    private static string ChooseAction(string destination, string home, Version installed, Version payload, bool running, ref bool startup, ref bool launch)
    {
        string title = TextFor("Madang Setup", "마당 설치");
        bool newer = installed != null && payload != null && installed > payload;
        string main = installed == null ? "install" : newer ? null : installed == payload ? "repair" : "update";
        string chosen = null;
        bool startupValue = startup, launchValue = launch;

        string heading;
        if (installed == null)
            heading = String.Format(TextFor("Install Madang {0}", "마당 {0} 설치"), ShortVersion(payload));
        else if (newer)
            heading = String.Format(TextFor("Madang {0} is newer than this Setup ({1})", "설치된 마당 {0}이(가) 이 설치 파일({1})보다 새 버전입니다"),
                ShortVersion(installed), ShortVersion(payload));
        else if (main == "repair")
            heading = String.Format(TextFor("Madang {0} is already installed", "마당 {0}이(가) 이미 설치되어 있습니다"), ShortVersion(installed));
        else
            heading = String.Format(TextFor("Update Madang {0} to {1}", "마당 {0}을(를) {1}(으)로 업데이트"), ShortVersion(installed), ShortVersion(payload));

        string body = String.Format(TextFor("Program folder:\n{0}", "프로그램 폴더:\n{0}"), destination);
        if (!String.IsNullOrEmpty(home))
            body += "\n\n" + String.Format(TextFor("Settings and data:\n{0}", "설정과 데이터:\n{0}"), home);
        if (installed == null)
            body += "\n\n" + TextFor(
                "Madang runs in the background on this PC. You manage it in your web browser.\n\n"
                + "Next: when installation finishes, setup opens in your browser. There you choose a server, "
                + "create the master password and register this PC.",
                "마당은 이 PC에서 백그라운드로 실행되며, 웹 브라우저에서 관리합니다.\n\n"
                + "다음 단계: 설치가 끝나면 브라우저에서 설정 화면이 열립니다. 그 화면에서 서버를 고르고, "
                + "마스터 비밀번호를 만들고, 이 PC를 등록합니다.");
        else if (newer)
            body += "\n\n" + TextFor(
                "This Setup can't replace a newer version. To use it, download the newer Setup, or remove Madang first.",
                "이 설치 파일로는 새 버전을 바꿀 수 없습니다. 새 설치 파일을 받거나, 먼저 마당을 제거하세요.");
        else
            body += "\n\n" + TextFor(
                "The current program folder is kept as a backup next to it. Your settings and data stay where they are.",
                "현재 프로그램 폴더는 바로 옆에 백업으로 남겨 둡니다. 설정과 데이터는 그대로 유지됩니다.");

        if (running)
            body += "\n\n" + TextFor(
                "Madang is running. Choose This PC settings > Connection and startup > Stop Madang. "
                + "Then choose Check again.",
                "마당이 실행 중입니다. 이 PC 설정 > 연결과 시작 > 마당 중지를 선택하세요. "
                + "그다음 [다시 확인]을 누르세요.");

        using (var form = new Form { Text = title, FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen, MinimizeBox = false, MaximizeBox = false, Font = SystemFonts.MessageBoxFont,
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(16) }) {
            var layout = new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, Dock = DockStyle.Fill };
            var headingLabel = new Label { Text = heading, AutoSize = true, MaximumSize = new Size(520, 0), Margin = new Padding(0, 0, 0, 10),
                Font = new Font(SystemFonts.MessageBoxFont.FontFamily, SystemFonts.MessageBoxFont.Size * 1.25f, FontStyle.Bold) };
            var bodyLabel = new Label { Text = body, AutoSize = true, MaximumSize = new Size(520, 0), Margin = new Padding(0, 0, 0, 12) };
            layout.Controls.Add(headingLabel);
            layout.Controls.Add(bodyLabel);

            CheckBox startupBox = null, launchBox = null;
            if (main != null && !running) {
                startupBox = new CheckBox { Text = TextFor("Start Madang when I sign in to Windows", "Windows에 로그인할 때 마당 시작"),
                    Checked = startupValue, AutoSize = true, Margin = new Padding(0, 0, 0, 4) };
                launchBox = new CheckBox { Text = main == "install"
                        ? TextFor("Open setup in my browser when installation finishes", "설치가 끝나면 브라우저에서 설정 열기")
                        : TextFor("Open Madang when Setup finishes", "설치가 끝나면 마당 열기"),
                    Checked = launchValue, AutoSize = true, Margin = new Padding(0, 0, 0, 12) };
                layout.Controls.Add(startupBox);
                layout.Controls.Add(launchBox);
            }

            var buttons = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = FlowDirection.RightToLeft, WrapContents = false, Anchor = AnchorStyles.Right, Margin = Padding.Empty };
            var cancel = new Button { Text = TextFor("Cancel", "취소"), DialogResult = DialogResult.Cancel, AutoSize = true, MinimumSize = new Size(88, 0) };
            buttons.Controls.Add(cancel);
            Button primary = null;

            if (running) {
                primary = new Button { Text = TextFor("Check again", "다시 확인"), AutoSize = true, MinimumSize = new Size(88, 0) };
                primary.Click += delegate { chosen = "retry"; form.DialogResult = DialogResult.OK; };
                buttons.Controls.Add(primary);
            } else {
                if (main != null) {
                    string label = main == "install" ? TextFor("Install", "설치")
                        : main == "repair" ? TextFor("Repair", "복구") : TextFor("Update", "업데이트");
                    primary = new Button { Text = label, AutoSize = true, MinimumSize = new Size(88, 0) };
                    primary.Click += delegate { chosen = main; form.DialogResult = DialogResult.OK; };
                    buttons.Controls.Add(primary);
                }
                if (installed != null) {
                    var remove = new Button { Text = TextFor("Remove…", "제거…"), AutoSize = true, MinimumSize = new Size(88, 0) };
                    remove.Click += delegate {
                        if (ConfirmRemove(form, destination, home)) { chosen = "remove"; form.DialogResult = DialogResult.OK; }
                    };
                    buttons.Controls.Add(remove);
                }
            }

            layout.Controls.Add(buttons);
            form.Controls.Add(layout);
            if (primary != null) form.AcceptButton = primary;
            form.CancelButton = cancel;
            form.Shown += delegate { if (primary != null) primary.Focus(); else cancel.Focus(); };

            if (form.ShowDialog() != DialogResult.OK || chosen == null) return null;
            if (chosen == main && startupBox != null) {
                startup = startupBox.Checked;
                launch = launchBox.Checked;
            }
            return chosen;
        }
    }

    private static bool ConfirmRemove(IWin32Window owner, string destination, string home)
    {
        string text = String.Format(TextFor(
            "Remove Madang from this PC?\n\nThe program folder is renamed to a backup next to it:\n{0}\n\n"
            + "Madang's shortcuts and link registration are removed. Your settings and data stay where they are",
            "이 PC에서 마당을 제거할까요?\n\n프로그램 폴더는 바로 옆에 백업 이름으로 바뀝니다:\n{0}\n\n"
            + "마당의 바로 가기와 링크 등록은 삭제됩니다. 설정과 데이터는 그대로 남습니다"), destination);
        text += String.IsNullOrEmpty(home) ? "." : ":\n" + home;
        return MessageBox.Show(owner, text, TextFor("Remove Madang", "마당 제거"),
            MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    }

    // Shown after a successful repair, update or remove, and after an install
    // that has a warning or will not open setup. launching: Madang starts after OK.
    private static void ShowResult(string action, string backup, string warning, bool launching)
    {
        string text;
        if (action == "remove")
            text = TextFor("Madang was removed. Your settings and data were kept.", "마당을 제거했습니다. 설정과 데이터는 남겨 두었습니다.");
        else if (action == "update")
            text = TextFor("Madang was updated.", "마당을 업데이트했습니다.");
        else if (action == "repair")
            text = TextFor("Madang was reinstalled.", "마당을 다시 설치했습니다.");
        else
            text = TextFor("Madang was installed.", "마당을 설치했습니다.");
        if (action == "install")
            text += " " + (launching
                ? TextFor("When you choose OK, setup opens in your web browser.",
                    "확인을 누르면 웹 브라우저에서 설정 화면이 열립니다.")
                : TextFor("To set it up, open Madang Host from the Start menu.",
                    "설정하려면 시작 메뉴에서 Madang Host를 여세요."));
        else if (action != "remove" && launching)
            text += " " + TextFor("Madang opens when you choose OK.", "확인을 누르면 마당이 열립니다.");
        if (!String.IsNullOrEmpty(backup))
            text += "\n\n" + String.Format(TextFor(
                "The previous program folder was kept as a backup. You can delete it once everything works:\n{0}",
                "이전 프로그램 폴더를 백업으로 남겨 두었습니다. 문제가 없으면 지워도 됩니다:\n{0}"), backup);
        if (!String.IsNullOrEmpty(warning))
            text += "\n\n" + warning;
        MessageBox.Show(text, TextFor("Madang Setup", "마당 설치"), MessageBoxButtons.OK,
            String.IsNullOrEmpty(warning) ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
    }
}
