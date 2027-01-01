using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Madang")]
[assembly: System.Reflection.AssemblyVersion("0.1.18.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("0.1.18")]

// Madang.exe: the per-user background launcher. It shows no window and no
// notification-area icon. The Madang.exe that starts the host keeps running
// beside it, holds the lifetime mutex and starts it again when the host asks
// to restart or ends unexpectedly. Every other call relays one command to that
// host and exits.
//
//   (no arguments), --open   local PC settings, including on an already configured PC
//   --settings <section>     exact section name or madang://settings/<section> link
//   --connect [name]         the window for a new ChatGPT connection, with a suggested name
//   --background             start the host if none runs; no page opens
//   --status                 one JSON line with running and active; exit 1 when none runs or it doesn't answer
//   --quit                   stop the host and wait until it is gone; exit 1 and JSON when it doesn't answer
//   --quit-idle              stop only when idle; exit 3 and JSON when work runs
internal static class Launcher
{
    private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    private const string SettingsPrefix = "madang://settings/";
    private static readonly string[] SettingsSections = { "home", "providers", "policy", "roots", "server", "security", "permissions", "dots", "automation" };
    private static readonly Regex ControlOrigin = new Regex("\"origin\"\\s*:\\s*\"(http://127\\.0\\.0\\.1:[0-9]{1,5})\"");
    private static readonly Regex ControlToken = new Regex("\"control\"\\s*:\\s*\"([A-Za-z0-9_-]{43})\"");
    private static readonly Regex ConnectName = new Regex(@"\A[A-Za-z0-9_-]{1,40}\z");
    // host/main.mjs restartExitCode: the settings page asked for a restart.
    private const int RestartRequested = 75;
    // The section the new host opens after a restart; the restart control lives there.
    private const string AfterRestart = "open/server";
    // A host that ended unexpectedly is started again after 1, 2, 4, 8 and 16
    // seconds. One that ran this long starts the count anew.
    private const int Restarts = 5;
    private static readonly TimeSpan Steady = TimeSpan.FromMinutes(5);

    // Set once the page request of this call was handed to a host, or its
    // failure was already shown, so Main never shows a second message.
    private static bool settled;
    // What Main tells about a start that failed. By then the mutexes are free,
    // so an unread message does not hold up the next start.
    private static string failed, failedDetail;

    private static int Fail(string what, int code, string detail = null)
    {
        settled = false;
        failed = what;
        failedDetail = detail;
        return code;
    }

    // MADANG_HOST_HOME, otherwise <user profile>\.madang\host as data-home.mjs
    // resolves it: Node's os.homedir() reads USERPROFILE first and falls back to
    // the profile folder.
    private static string HostHome()
    {
        string home = Environment.GetEnvironmentVariable("MADANG_HOST_HOME");
        if (String.IsNullOrEmpty(home)) {
            string profile = Environment.GetEnvironmentVariable("USERPROFILE");
            if (String.IsNullOrEmpty(profile))
                profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            home = Path.Combine(profile, ".madang", "host");
        }
        // The host runs with Root as its working directory.
        return Path.Combine(Root, home);
    }

    private static bool UseKorean()
    {
        try {
            // The host writes one JSON string. An absent or invalid preference
            // has the same meaning as "auto".
            var file = new FileInfo(Path.Combine(HostHome(), "language.json"));
            if (file.Exists && file.Length <= 64) {
                string language = File.ReadAllText(file.FullName).Trim();
                if (language == "\"ko\"") return true;
                if (language == "\"en\"") return false;
            }
        } catch (Exception) { /* The host may be replacing the file. */ }
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ko";
    }

    // Accept a bare section or a link with the exact protocol prefix.
    // No URI parsing, decoding or case folding, so no other spelling is accepted.
    private static string SettingsSection(string uri)
    {
        if (uri == null) return null;
        string section = uri.StartsWith(SettingsPrefix, StringComparison.Ordinal)
            ? uri.Substring(SettingsPrefix.Length) : uri;
        foreach (string known in SettingsSections)
            if (String.Equals(section, known, StringComparison.Ordinal)) return known;
        return null;
    }

    // Send one control command to the running local host, without starting Node.
    // Returns false when no host accepts it. The control token never leaves this
    // process except to the loopback origin the host recorded.
    private static bool Relay(string route)
    {
        string text;
        try {
            var file = new FileInfo(Path.Combine(HostHome(), "control.json"));
            if (!file.Exists || file.Length > 4096) return false;
            text = File.ReadAllText(file.FullName, Encoding.UTF8);
        } catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        Match origin = ControlOrigin.Match(text), control = ControlToken.Match(text);
        if (!origin.Success || !control.Success) return false;
        HttpWebRequest request;
        try { request = (HttpWebRequest)WebRequest.Create(origin.Groups[1].Value + "/command/" + route); }
        catch (UriFormatException) { return false; }
        request.Method = "POST";
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.KeepAlive = false;
        request.Timeout = 4000;
        request.ReadWriteTimeout = 4000;
        request.ContentLength = 0;
        request.ServicePoint.Expect100Continue = false;
        request.Headers[HttpRequestHeader.Authorization] = "Bearer " + control.Groups[1].Value;
        try {
            using (var response = (HttpWebResponse)request.GetResponse())
                return response.StatusCode == HttpStatusCode.OK;
        } catch (WebException) { return false; }
    }

    private static bool TryRelay(string route)
    {
        try { return Relay(route); }
        catch (Exception) { return false; }
    }

    [DllImport("kernel32.dll")]
    private static extern bool AttachConsole(uint processId);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int handle);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);
    private const int ShuttingDown = 0x2000;

    // supervised: this process starts the host again when it asks for that with
    // RestartRequested. Never inherited by a host this process does not watch.
    private static Process Start(string command, bool supervised)
    {
        var info = new ProcessStartInfo(Path.Combine(Root, "node.exe"), "host/main.mjs " + command) {
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        info.EnvironmentVariables.Remove("MADANG_HOST_SUPERVISOR");
        if (supervised) {
            info.EnvironmentVariables["MADANG_HOST_SUPERVISOR"] = "1";
            // Supervise drains it and shows only fixed data-folder messages, so
            // a host that cannot start (for example, while another Host still
            // holds the data folder) can say why.
            info.RedirectStandardError = true;
            info.StandardErrorEncoding = Encoding.UTF8;
        }
        // Use the same Windows known folder as Setup, including a relocated
        // Startup folder. Portable and isolated profiles keep their own path.
        info.EnvironmentVariables.Remove("MADANG_HOST_STARTUP_DIR");
        if (supervised) {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!String.IsNullOrEmpty(local) && String.Equals(Root.TrimEnd('\\'),
                Path.Combine(local, "Programs", "Madang"), StringComparison.OrdinalIgnoreCase)) {
                string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup,
                    Environment.SpecialFolderOption.DoNotVerify);
                if (!String.IsNullOrEmpty(startup)) info.EnvironmentVariables["MADANG_HOST_STARTUP_DIR"] = startup;
            }
        }
        info.EnvironmentVariables["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"] = "false";
        return Process.Start(info);
    }

    // Run one short host command and pass its JSON output on.
    private static int Command(string command)
    {
        using (var child = Start(command, false)) {
            var output = child.StandardOutput.ReadToEnd();
            child.WaitForExit();
            if (GetStdHandle(-11) == IntPtr.Zero) AttachConsole(UInt32.MaxValue);
            using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                writer.Write(output);
            return child.ExitCode;
        }
    }

    // The command that opens a page in a host this process does not own.
    private static string Route(string command, string section)
    {
        if (command == "--open") return "open";
        if (command == "--settings") return "open/" + section;
        // The argument of --connect is already checked: a name, or nothing.
        if (command == "--connect") return section == null ? "connect" : "connect/" + section;
        return null;
    }

    // host/main.mjs prefixes the fixed data-home.mjs messages with this. Every
    // other line on standard error (warnings, paths of other tools, anything a
    // dependency prints) is discarded and never shown.
    private const string DataMessagePrefix = "MADANG_DATA: ";

    private static void ShowError(string what, string detail = null)
    {
        settled = true;
        bool ko = UseKorean();
        string text;
        // Portable copies have no shortcuts, so point at Madang.exe itself.
        if (what == "hung")
            text = ko ? "마당이 켜져 있지만 답하지 않습니다. 잠시 기다리세요. 그대로면 PC를 다시 시작하세요."
                      : "Madang is running but doesn't answer. Wait a moment. If it stays like this, restart the PC.";
        else if (what == "ended")
            text = (ko ? "마당이 여러 번 뜻밖에 끝나서 더 켜지 않습니다. Madang.exe를 다시 실행하세요. 또 그러면 PC를 다시 시작하세요."
                       : "Madang ended unexpectedly several times and isn't started again. Run Madang.exe again. If it happens again, restart the PC.") +
                (String.IsNullOrEmpty(detail) ? "" : "\n\n" + detail);
        else if (!String.IsNullOrEmpty(detail))
            text = (ko ? "마당을 시작할 수 없습니다." : "Madang couldn't start.") + "\n\n" + detail;
        else if (what == "start")
            text = ko ? "마당을 시작할 수 없습니다. 마당 폴더의 파일을 확인해 주세요." : "Madang couldn't start. Check the files in the Madang folder.";
        else if (what == "restart")
            text = ko ? "마당을 다시 시작하지 못했습니다. Madang.exe를 다시 실행하세요."
                      : "Madang couldn't restart. Run Madang.exe again.";
        else if (what == "--settings")
            text = ko ? "마당 설정을 열 수 없습니다. 잠시 후 Madang.exe를 다시 실행하세요."
                      : "Madang couldn't open settings. Wait a moment, then run Madang.exe again.";
        else
            text = ko ? "마당을 열 수 없습니다. 잠시 후 Madang.exe를 다시 실행하세요."
                      : "Madang couldn't open. Wait a moment, then run Madang.exe again.";
        MessageBox.Show(text, ko ? "마당" : "Madang", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    // A host that has just written control.json can take a moment to answer.
    private static bool RelaySoon(string route)
    {
        for (int attempt = 0; attempt < 3; attempt++) {
            if (attempt > 0) Thread.Sleep(500);
            if (TryRelay(route)) return true;
        }
        return false;
    }

    private static bool Acquire(Mutex mutex, int timeout)
    {
        try { return mutex.WaitOne(timeout); }
        catch (AbandonedMutexException) { return true; }
    }

    // Run the host until it ends as asked (exit code 0), starting it again when
    // it exits with RestartRequested and, after a pause, when it ended
    // unexpectedly: short of memory, ended in Task Manager, a defect. The
    // lifetime mutex stays held the whole time, so no other Madang.exe starts a
    // second host in between. Entered with the gate held; the gate is held again
    // until a restarted host runs, so a concurrent Madang.exe waits for it
    // instead of failing.
    private static int Supervise(Mutex gate, ref bool gated, string first)
    {
        bool restarted = false;
        int ended = 0;
        while (true) {
            int code;
            string detail = null;
            using (var host = Start("--background", true)) {
                var up = Stopwatch.StartNew();
                var errors = new StringBuilder();
                host.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                    if (e.Data == null || !e.Data.StartsWith(DataMessagePrefix, StringComparison.Ordinal)) return;
                    string line = e.Data.Substring(DataMessagePrefix.Length).Trim();
                    lock (errors) if (line.Length > 0 && errors.Length + line.Length <= 1024) errors.AppendLine(line);
                };
                host.BeginErrorReadLine();
                // The host emits a line once its local listener can accept commands.
                if (host.StandardOutput.ReadLine() == null) {
                    // Also waits until standard error has been read to the end.
                    host.WaitForExit();
                    code = host.ExitCode;
                    // A host started without Madang.exe answered in the meantime.
                    if (code == 0) return first == null || RelaySoon(first) ? 0 : 1;
                    lock (errors) detail = errors.ToString().Trim();
                    if (ended == 0) return Fail(restarted ? "restart" : "start", code, detail);
                } else {
                    host.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
                    gate.ReleaseMutex();
                    gated = false;
                    if (first != null) {
                        if (!RelaySoon(first)) ShowError(restarted ? "restart" : (first.StartsWith("open/", StringComparison.Ordinal) ? "--settings" : "--open"));
                        settled = true;
                        first = null;
                    }
                    host.WaitForExit();
                    code = host.ExitCode;
                    if (code == 0) return 0;
                    if (up.Elapsed > Steady) ended = 0;
                }
            }
            if (!gated && !Acquire(gate, 60000)) return Fail("restart", 1);
            gated = true;
            if (code == RestartRequested) {
                ended = 0;
                restarted = true;
                first = AfterRestart;
                continue;
            }
            if (++ended > Restarts) return Fail("ended", code, detail);
            Thread.Sleep(500 << ended);
            // Signing out of Windows ends the host as well.
            if (GetSystemMetrics(ShuttingDown) != 0) return code;
        }
    }

    private static int Run(string command, string section)
    {
        string id;
        using (var hash = SHA256.Create())
            id = @"Local\Madang-" + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Root.ToUpperInvariant())));

        // Serialize startup and control commands so a concurrent --open cannot start a second host.
        using (var gate = new Mutex(false, id + "-start"))
        using (var lifetime = new Mutex(false, id)) {
            if (!Acquire(gate, 60000)) return 1;
            bool gated = true, owner = false;
            string route = Route(command, section);
            string probe = route ?? "status";
            try {
                if (command == "--status") return Command(command);
                if (command == "--quit" || command == "--quit-idle") {
                    int result = Command(command);
                    if (result != 0) return result;
                    owner = Acquire(lifetime, 30000);
                    return owner ? 0 : 1;
                }
                owner = Acquire(lifetime, 0);
                if (!owner) {
                    // Another Madang.exe runs the host.
                    if (TryRelay(probe)) return 0;
                    // Its host is stopping, restarting or still starting. Wait for an
                    // answer or for the lifetime without blocking that Madang.exe at the gate.
                    gate.ReleaseMutex();
                    gated = false;
                    DateTime deadline = DateTime.UtcNow.AddSeconds(30);
                    while (!owner) {
                        if (DateTime.UtcNow >= deadline) return Fail("hung", 1);
                        Thread.Sleep(250);
                        if (TryRelay(probe)) return 0;
                        if (!Acquire(gate, 1000)) continue;
                        gated = true;
                        owner = Acquire(lifetime, 0);
                        if (!owner) { gate.ReleaseMutex(); gated = false; }
                    }
                }
                // A host started without Madang.exe answers for itself.
                if (TryRelay(probe)) return 0;
                return Supervise(gate, ref gated, route);
            } finally {
                if (gated) gate.ReleaseMutex();
                if (owner) lifetime.ReleaseMutex();
            }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string command = args.Length == 0 ? "--open" : args[0];
        string section = null;
        if (command == "--settings") {
            // Windows starts "Madang.exe --settings "%1"" for madang:// links.
            if (args.Length != 2) return 2;
            section = SettingsSection(args[1]);
            if (section == null) return 2;
        } else if (command == "--connect") {
            // Another program hands over a name. Anything that is no name is ignored; the window opens all the same.
            if (args.Length > 2) return 2;
            if (args.Length == 2 && ConnectName.IsMatch(args[1])) section = args[1];
        } else if (args.Length > 1 || (command != "--open" && command != "--background" &&
            command != "--status" && command != "--quit" && command != "--quit-idle")) return 2;
        int result;
        try { result = Run(command, section); }
        catch (Exception) { result = 1; }
        // --status and --quit answer with JSON.
        if (result != 0 && !settled && command != "--status" && !command.StartsWith("--quit", StringComparison.Ordinal))
            ShowError(failed ?? command, failedDetail);
        return result;
    }
}
