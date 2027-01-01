using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("Madang Setup")]
[assembly: AssemblyVersion("0.1.18.0")]
[assembly: AssemblyInformationalVersion("0.1.18")]

internal static partial class Setup
{
    private static readonly Regex Release = new Regex("^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$");
    private static readonly Regex ControlPort = new Regex("\"origin\"\\s*:\\s*\"http://127\\.0\\.0\\.1:([0-9]{1,5})\"");
    private static readonly string[] MarkerFiles = { "Madang.exe", "node.exe", "package.json", @"host\main.mjs" };

    private static string TextFor(string english, string korean)
    {
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ko" ? korean : english;
    }

    private static string CurrentUserFolder()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (String.IsNullOrEmpty(local))
            throw new IOException(TextFor("Windows couldn't find your user folder.", "사용자 폴더를 찾을 수 없습니다."));
        return Path.Combine(local, "Programs", "Madang");
    }

    private static string RegisterLinks(string destination)
    {
        var info = new ProcessStartInfo(Path.Combine(destination, "node.exe"), "-- host/main.mjs --register-links") {
            WorkingDirectory = destination, UseShellExecute = false, CreateNoWindow = true
        };
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        info.EnvironmentVariables["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"] = "false";
        try {
            using (var child = Process.Start(info)) {
                child.WaitForExit();
                if (child.ExitCode == 0) return null;
            }
        } catch (Exception) { }
        return TextFor("Open Madang Settings from Start. The settings link could not be registered.",
            "설정 링크를 등록하지 못했습니다. 시작 메뉴에서 Madang Settings를 여세요.");
    }

    // Runs work on a worker thread behind a marquee window and rethrows its failure here.
    private static void WithProgress(string title, Action work, string status = null)
    {
        using (var form = new Form { Text = title, ControlBox = false, Width = 420, Height = String.IsNullOrEmpty(status) ? 90 : 130,
            StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog, Font = SystemFonts.MessageBoxFont }) {
            form.Controls.Add(new ProgressBar { Style = ProgressBarStyle.Marquee, Dock = DockStyle.Fill });
            if (!String.IsNullOrEmpty(status))
                form.Controls.Add(new Label { Text = status, Dock = DockStyle.Top, AutoSize = false, Height = 40 });
            form.Padding = new Padding(16);
            var task = new Task(work);
            form.Shown += async delegate {
                task.Start();
                try { await task; } catch (Exception) { /* Rethrow on the main thread below. */ }
                form.Close();
            };
            Application.Run(form);
            task.GetAwaiter().GetResult();
        }
    }

    // ---- Update -------------------------------------------------------------
    // An update never runs anything from the installed folder, never deletes it
    // and never touches the host data folder. The installed folder is renamed to
    // a unique sibling backup in one step, after every check has passed.

    private static bool IsLink(FileSystemInfo item)
    {
        return (item.Attributes & FileAttributes.ReparsePoint) != 0;
    }

    // A complete payload must have every marker. For maintenance only, allow
    // one missing component if the remaining files identify the Windows app.
    private static Version ParsePackage(string text)
    {
        object name, version;
        try {
            var json = new System.Web.Script.Serialization.JavaScriptSerializer { MaxJsonLength = 65536, RecursionLimit = 32 };
            var data = json.DeserializeObject(text) as System.Collections.Generic.Dictionary<string, object>;
            if (data == null || !data.TryGetValue("name", out name) || (name as string) != "madang" ||
                !data.TryGetValue("version", out version) || !(version is string) || !Release.IsMatch((string)version)) return null;
            return new Version((string)version);
        } catch (ArgumentException) { return null; }
          catch (InvalidOperationException) { return null; }
    }

    internal static Version InstalledVersion(string folder)
    {
        return Identify(folder, false);
    }

    private static Version Identify(string folder, bool maintenance)
    {
        var directory = new DirectoryInfo(folder);
        if (!directory.Exists || IsLink(directory)) return null;
        var host = new DirectoryInfo(Path.Combine(folder, "host"));
        if (!host.Exists || IsLink(host)) return null;
        int missing = 0;
        foreach (string name in MarkerFiles) {
            var file = new FileInfo(Path.Combine(folder, name));
            if (!file.Exists) {
                if (!maintenance || ++missing > 1 || Directory.Exists(file.FullName)) return null;
            } else if (IsLink(file)) return null;
        }
        if (missing > 0) {
            foreach (string name in new [] { "madang.mjs", "server.mjs", @"host\control.mjs" }) {
                var file = new FileInfo(Path.Combine(folder, name));
                if (!file.Exists || IsLink(file)) return null;
            }
        }
        var manifest = new FileInfo(Path.Combine(folder, "package.json"));
        if (!manifest.Exists) {
            // Read the launcher's version resource without executing it.
            var info = FileVersionInfo.GetVersionInfo(Path.Combine(folder, "Madang.exe"));
            if (info.FileDescription != "Madang" || !Release.IsMatch(info.ProductVersion ?? "")) return null;
            return new Version(info.ProductVersion);
        }
        if (manifest.Length > 65536) return null;
        return ParsePackage(File.ReadAllText(manifest.FullName, Encoding.UTF8));
    }

    private static Version PayloadVersion()
    {
        using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var archive = new ZipArchive(data, ZipArchiveMode.Read)) {
            var entry = archive.GetEntry("package.json");
            Version version = null;
            if (entry != null && entry.Length <= 65536)
                using (var reader = new StreamReader(entry.Open(), Encoding.UTF8))
                    version = ParsePackage(reader.ReadToEnd());
            if (version == null)
                throw new InvalidDataException(TextFor("This Setup file is damaged. Download it again.",
                    "설치 파일이 손상되었습니다. 다시 내려받아 주세요."));
            return version;
        }
    }

    // The same names Madang.exe uses: its lifetime mutex, and with "-start" its
    // startup gate. Madang.exe hashes its base directory, which ends in "\".
    private static string MutexId(string folder)
    {
        string root = folder.TrimEnd('\\') + "\\";
        using (var hash = SHA256.Create())
            return @"Local\Madang-" + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
    }

    private static bool Acquire(Mutex mutex, int timeout)
    {
        try { return mutex.WaitOne(timeout); }
        catch (AbandonedMutexException) { return true; }
    }

    // One Setup per folder at a time, whether it installs or updates.
    private static int Exclusive(string destination, Func<int> body)
    {
        using (var mutex = new Mutex(false, MutexId(destination) + "-setup")) {
            if (!Acquire(mutex, 0))
                throw new IOException(TextFor("Another Madang Setup is already running. Wait for it to finish.",
                    "다른 마당 설치 프로그램이 실행 중입니다. 끝난 뒤 다시 시도해 주세요."));
            try { return body(); } finally { mutex.ReleaseMutex(); }
        }
    }

    // Resolved as Madang.exe and data-home.mjs do: MADANG_HOST_HOME relative to
    // the install folder, otherwise <user profile>\.madang\host.
    private static string HostHome(string folder)
    {
        string home = Environment.GetEnvironmentVariable("MADANG_HOST_HOME");
        if (String.IsNullOrEmpty(home)) {
            string profile = Environment.GetEnvironmentVariable("USERPROFILE");
            if (String.IsNullOrEmpty(profile))
                profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            home = Path.Combine(profile, ".madang", "host");
        }
        return Path.GetFullPath(Path.Combine(folder.TrimEnd('\\') + "\\", home)).TrimEnd('\\');
    }

    private static bool Inside(string path, string folder)
    {
        return String.Equals(path, folder, StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase);
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static string ImagePath(int processId)
    {
        IntPtr process = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, processId);
        if (process == IntPtr.Zero) return null;
        try {
            var name = new StringBuilder(32768);
            int size = name.Capacity;
            return QueryFullProcessImageName(process, 0, name, ref size) ? name.ToString(0, size) : null;
        } finally { CloseHandle(process); }
    }

    // A program started from the folder: Madang.exe, node.exe or a tool under node_modules.
    private static bool ProgramRunsFrom(string folder)
    {
        foreach (Process process in Process.GetProcesses()) {
            try {
                string image = ImagePath(process.Id);
                if (image != null && Inside(image, folder)) return true;
            } finally { process.Dispose(); }
        }
        return false;
    }

    // The host removes control.json when it stops; a leftover file only counts
    // when something still accepts connections on its loopback port.
    private static bool HostAnswers(string home)
    {
        string text;
        try {
            var file = new FileInfo(Path.Combine(home, "control.json"));
            if (!file.Exists || file.Length > 4096) return false;
            text = File.ReadAllText(file.FullName, Encoding.UTF8);
        } catch (Exception) { return false; }
        Match origin = ControlPort.Match(text);
        int port;
        if (!origin.Success || !Int32.TryParse(origin.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out port) ||
            port < 1 || port > 65535) return false;
        using (var client = new TcpClient()) {
            try {
                IAsyncResult connect = client.BeginConnect(IPAddress.Loopback, port, null, null);
                if (!connect.AsyncWaitHandle.WaitOne(1500)) return false;
                client.EndConnect(connect);
                return true;
            } catch (SocketException) { return false; }
        }
    }

    private static Exception RunningError()
    {
        return new IOException(TextFor(
            "Stop Madang in This PC settings under Connection and startup, then retry.",
            "이 PC 설정의 연결과 시작에서 마당을 중지한 후 다시 시도하세요."));
    }

    // True when Madang.exe holds its lifetime mutex, a program from the folder
    // runs, or a host answers on the recorded control port.
    private static bool Running(string destination)
    {
        string id = MutexId(destination);
        // Probe under the startup gate so a Madang.exe starting now never sees this probe as a running host.
        using (var gate = new Mutex(false, id + "-start"))
        using (var lifetime = new Mutex(false, id)) {
            if (!Acquire(gate, 15000)) return true;
            try {
                if (!Acquire(lifetime, 0)) return true;
                lifetime.ReleaseMutex();
            } finally { gate.ReleaseMutex(); }
        }
        return ProgramRunsFrom(destination) || HostAnswers(HostHome(destination));
    }

    private static void CheckPath(string destination)
    {
        for (var dir = new DirectoryInfo(destination); dir != null; dir = dir.Parent) {
            if (File.Exists(dir.FullName) || (dir.Exists && IsLink(dir)))
                throw new IOException(TextFor("Setup needs a regular installation folder without links.",
                    "설치 경로에 파일이나 링크가 있습니다. 일반 폴더를 사용하세요.") + "\n" + dir.FullName);
        }
        if (Inside(HostHome(destination), destination))
            throw new IOException(TextFor("Move the Host data folder outside the installation before continuing.",
                "호스트 데이터 폴더를 설치 폴더 밖으로 옮긴 뒤 다시 시도하세요."));
    }

    private static Version Existing(string destination)
    {
        CheckPath(destination);
        if (!Directory.Exists(destination)) return null;
        var installed = Identify(destination, true);
        if (installed == null)
            throw new IOException(TextFor("Setup couldn't identify this folder as a Madang installation. It is unchanged.",
                "마당 설치본으로 확인할 수 없어 폴더를 그대로 두었습니다.") + "\n" + destination);
        return installed;
    }

    private static void Move(string from, string to)
    {
        // A virus scanner may briefly hold files that were just written.
        for (int attempt = 1; ; attempt++) {
            try { Directory.Move(from, to); return; }
            catch (IOException) { if (attempt == 5) throw; }
            catch (UnauthorizedAccessException) { if (attempt == 5) throw; }
            Thread.Sleep(400);
        }
    }

    // Puts the folder staged next to destination in its place.
    //  1. Renames destination to a new sibling "Madang-backup-<32 hex>".
    //  2. Renames staged to destination.
    //  3. Calls valid(destination); false or an exception fails the swap.
    // Returns the backup path, which stays on disk. On failure after step 1, the
    // staged folder goes back to its own path and the backup back to destination,
    // and the IOException says so; if that isn't possible, it names the backup.
    // Deletes nothing. The caller holds the locks and owns the staged folder.
    internal static string Swap(string destination, string staged, Func<string, bool> valid)
    {
        string backup = BackupName(destination);
        try { Move(destination, backup); }
        catch (Exception e) {
            throw new IOException(TextFor(
                "Madang's folder is in use, so Setup didn't change it. Quit Madang, close windows and programs using that folder, and try again.",
                "마당 폴더를 사용 중이어서 바꾸지 않았습니다. 마당을 종료하고 그 폴더를 쓰는 창과 프로그램을 닫은 뒤 다시 시도해 주세요.") + "\n" + e.Message, e);
        }
        bool placed = false;
        try {
            Move(staged, destination);
            placed = true;
            if (!valid(destination))
                throw new InvalidDataException(TextFor("The new files didn't pass the check.", "새 파일을 확인하지 못했습니다."));
            return backup;
        } catch (Exception e) {
            try {
                if (placed) Move(destination, staged);
                Move(backup, destination);
            } catch (Exception) {
                throw new IOException(String.Format(TextFor(
                    "Madang couldn't update and couldn't put the previous version back by itself. The previous version is unchanged in:\n{0}\nTo restore it, quit programs using these folders, move away {1} if it exists, and rename the backup folder to {2}.",
                    "마당을 업데이트하지 못했고 이전 버전도 자동으로 되돌리지 못했습니다. 이전 버전은 다음 폴더에 그대로 있습니다.\n{0}\n되돌리려면 이 폴더들을 쓰는 프로그램을 닫고, {1} 폴더가 있으면 다른 곳으로 옮긴 뒤 백업 폴더 이름을 {2}(으)로 바꾸세요."),
                    backup, destination, Path.GetFileName(destination)) + "\n" + e.Message, e);
            }
            throw new IOException(TextFor("Madang couldn't update. The previous version was put back unchanged.",
                "마당을 업데이트하지 못했습니다. 이전 버전을 그대로 되돌려 두었습니다.") + "\n" + e.Message, e);
        }
    }

    // Only publish a checked sibling. Recheck everything after taking the
    // launcher's two locks, including the version the owner actually saw.
    private static string Change(string destination, string action, Version installed, Version payload)
    {
        string stage = null;
        try {
            if (action != "remove") {
                stage = Path.Combine(Path.GetDirectoryName(destination), "Madang-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(stage);
                using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                using (var archive = new ZipArchive(data, ZipArchiveMode.Read))
                    archive.ExtractToDirectory(stage);
                if (InstalledVersion(stage) != payload)
                    throw new InvalidDataException(TextFor("The new files failed validation.", "새 설치 파일을 확인하지 못했습니다."));
            }
            string id = MutexId(destination);
            using (var gate = new Mutex(false, id + "-start"))
            using (var lifetime = new Mutex(false, id)) {
                if (!Acquire(gate, 15000)) throw RunningError();
                try {
                    if (!Acquire(lifetime, 0)) throw RunningError();
                    try {
                        if (Existing(destination) != installed)
                            throw new IOException(TextFor("The installation changed. Start Setup again.",
                                "설치 폴더가 바뀌었습니다. 설치기를 다시 실행하세요."));
                        if (installed == null) {
                            Directory.Move(stage, destination);
                            return null;
                        }
                        if (ProgramRunsFrom(destination) || HostAnswers(HostHome(destination))) throw RunningError();
                        if (action == "remove") {
                            string backup = BackupName(destination);
                            Move(destination, backup);
                            return backup;
                        }
                        return Swap(destination, stage, delegate(string folder) { return InstalledVersion(folder) == payload; });
                    } finally { lifetime.ReleaseMutex(); }
                } finally { gate.ReleaseMutex(); }
            }
        } finally {
            // A retained backup is never a cleanup target.
            if (stage != null && Directory.Exists(stage))
                try { Directory.Delete(stage, true); } catch (Exception) { }
        }
    }

    private static string BackupName(string folder)
    {
        return Path.Combine(Path.GetDirectoryName(folder), "Madang-backup-" + Guid.NewGuid().ToString("N"));
    }

    private static int Maintain(string destination, string action, bool test)
    {
        bool interactive = action == null;
        Version payload = PayloadVersion();
        Version installed = Existing(destination);
        bool startup = false, launch = interactive;
        if (interactive) {
            Application.EnableVisualStyles();
            do {
                installed = Existing(destination);
                startup = installed == null || StartsAtLogin(destination);
                action = ChooseAction(destination, HostHome(destination), installed, payload,
                    installed != null && Running(destination), ref startup, ref launch);
                if (action == null) return 2;
            } while (action == "retry");
        }
        if ((installed == null) != (action == "install"))
            throw new IOException(TextFor("Check the installation folder and the requested action.",
                "설치 폴더와 요청한 작업을 확인하세요."));
        if (installed != null && action != "remove" && payload < installed)
            throw new IOException(TextFor("Setup cannot downgrade Madang.", "이전 버전으로 돌아갈 수 없습니다."));
        if (action == "repair" && installed != payload)
            throw new IOException(TextFor("Repair requires the same version. Use Update to install a newer version.",
                "복구에는 같은 버전이 필요합니다. 새 버전을 설치하려면 업데이트하세요."));
        if (installed != null && Running(destination)) throw RunningError();
        string backup = null;
        Action change = delegate { backup = Change(destination, action, installed, payload); };
        if (interactive) WithProgress(TextFor("Madang Setup", "마당 설치"), change);
        else change();
        if (!interactive && backup != null) {
            using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                writer.WriteLine(backup);
        }
        if (test) return 0;

        // Once the folder change has committed, optional shell integration
        // failures are warnings. Never rerun the swap or discard the backup.
        bool remove = action == "remove";
        string warning;
        try { warning = ApplyLinks(destination, remove, interactive ? (bool?)startup : null); }
        catch (Exception e) { warning = e.Message; }
        if (!remove) {
            try {
                string linkWarning = RegisterLinks(destination);
                if (linkWarning != null) warning = (warning + "\n" + linkWarning).Trim();
            } catch (Exception e) { warning = (warning + "\n" + e.Message).Trim(); }
        }
        if (!interactive) {
            if (!String.IsNullOrEmpty(warning)) Console.Error.WriteLine(warning);
            return 0;
        }
        bool launching = !remove && launch;
        // A clean first install goes straight on to setup in the browser: no
        // backup or warning to read, so no message to dismiss first. Every other
        // outcome keeps its result message, which says what happens next.
        if (!(action == "install" && launching && backup == null && String.IsNullOrEmpty(warning)))
            ShowResult(action, backup, warning, launching);
        if (launching) Launch(destination, action == "install");
        return 0;
    }

    // Starts Madang.exe --open to show local settings on every installation.
    // Waits behind a short notice until the host answers,
    // the launcher ends (it reports its own failures) or 30 seconds pass.
    private static void Launch(string destination, bool firstRun)
    {
        Process launcher;
        try {
            var info = new ProcessStartInfo(Path.Combine(destination, "Madang.exe"), "--open") {
                WorkingDirectory = destination, UseShellExecute = false
            };
            info.EnvironmentVariables["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"] = "false";
            launcher = Process.Start(info);
        } catch (Exception) {
            MessageBox.Show(TextFor(
                "Setup couldn't start Madang. Open Madang Host from the Start menu to continue.",
                "마당을 시작하지 못했습니다. 시작 메뉴에서 Madang Host를 열어 이어서 진행하세요."),
                TextFor("Madang Setup", "마당 설치"), MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        string home = HostHome(destination);
        try {
            WithProgress(TextFor("Madang Setup", "마당 설치"), delegate {
                DateTime deadline = DateTime.UtcNow.AddSeconds(30);
                while (DateTime.UtcNow < deadline && !HostAnswers(home)) {
                    try { if (launcher.WaitForExit(400)) return; }
                    catch (Exception) { return; }
                }
            }, firstRun
                ? TextFor("Starting Madang. Setup opens in your web browser in a moment.",
                    "마당을 시작하고 있습니다. 잠시 후 웹 브라우저에서 설정 화면이 열립니다.")
                : TextFor("Starting Madang…", "마당을 시작하고 있습니다…"));
        } catch (Exception) {
            // Waiting is only a courtesy; the launcher shows its own errors.
        } finally { launcher.Dispose(); }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try {
            string destination, action = null;
            bool test = args.Length == 2;
            if (args.Length > 2) return 2;
            if (args.Length > 0) {
                var match = Regex.Match(args[0], test
                    ? @"\A--test-(install|update|repair|remove)\z"
                    : @"\A--(install|update|repair|remove)-current-user\z");
                if (!match.Success) return 2;
                action = match.Groups[1].Value;
            }
            if (test) {
                destination = Path.GetFullPath(args[1]).TrimEnd('\\');
                string temp = Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\') + "\\";
                if (!destination.StartsWith(temp, StringComparison.OrdinalIgnoreCase) ||
                    !String.Equals(args[1].TrimEnd('\\'), destination, StringComparison.OrdinalIgnoreCase)) return 2;
            } else destination = CurrentUserFolder();
            return Exclusive(destination, delegate { return Maintain(destination, action, test); });
        } catch (Exception e) {
            if (args.Length == 0)
                MessageBox.Show(TextFor("Madang installation failed.", "마당 설치를 완료하지 못했습니다.") + "\n" + e.Message,
                    TextFor("Madang Setup", "마당 설치"),
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            else Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
