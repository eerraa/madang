using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;

// Start menu, sign-in shortcuts and removal of the madang:// registration.
// Setup only changes what it can prove is its own: a shortcut whose target is
// this installation's Madang.exe with the exact arguments Madang writes, and a
// user-hive madang key whose whole shape and every value are what the host
// wrote (host/main.mjs registerLinks). Anything
// else, including links, junctions and changed copies, stays as it is and is
// reported as a warning.
internal static partial class Setup
{
    internal const string HostShortcutName = "Madang Host.lnk";
    internal const string SettingsShortcutName = "Madang Settings.lnk";
    internal const string OpenArguments = "--open";
    internal const string SettingsArguments = "--settings madang://settings/home";
    internal const string BackgroundArguments = "--background";
    private const string ClassesPath = @"Software\Classes";
    private const string SchemeName = "madang";

    internal enum ShortcutState { Missing, Owned, Foreign }

    // ---- Pure checks (no file system, COM or registry access) ------------------

    internal static string LauncherPath(string destination)
    {
        return Path.Combine(destination, "Madang.exe");
    }

    // Only a regular file can be one of Madang's shortcuts. A directory,
    // junction, symbolic link or device at the path is never touched.
    internal static bool PlainFile(FileAttributes attributes)
    {
        return (attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) == 0;
    }

    internal static bool OwnsShortcut(string target, string arguments, string destination, string expected)
    {
        return !String.IsNullOrEmpty(target) && arguments != null &&
            String.Equals(target, LauncherPath(destination), StringComparison.OrdinalIgnoreCase) &&
            String.Equals(arguments, expected, StringComparison.Ordinal);
    }

    // The registry values host/main.mjs writes for this folder.
    internal static string SchemeIcon(string destination)
    {
        return "\"" + LauncherPath(destination) + "\",0";
    }

    internal static string SchemeCommand(string destination)
    {
        return "\"" + LauncherPath(destination) + "\" --settings \"%1\"";
    }

    // A detached copy of a registry key, so the ownership rule can be checked
    // on data built in a test. Truncated marks a key that was not read fully.
    internal sealed class RegistryNode
    {
        public readonly Dictionary<string, RegistryValueKind> Kinds =
            new Dictionary<string, RegistryValueKind>(StringComparer.Ordinal);
        public readonly Dictionary<string, object> Values = new Dictionary<string, object>(StringComparer.Ordinal);
        public readonly Dictionary<string, RegistryNode> Keys = new Dictionary<string, RegistryNode>(StringComparer.Ordinal);
        public bool Truncated;

        public RegistryNode Value(string name, string text)
        {
            Kinds[name] = RegistryValueKind.String;
            Values[name] = text;
            return this;
        }

        public RegistryNode Key(string name, RegistryNode child)
        {
            Keys[name] = child;
            return this;
        }
    }

    private static bool Shape(RegistryNode key, string[] keys, string[] values)
    {
        if (key == null || key.Truncated || key.Keys.Count != keys.Length || key.Values.Count != values.Length ||
            key.Kinds.Count != values.Length) return false;
        foreach (string name in keys)
            if (!key.Keys.ContainsKey(name)) return false;
        foreach (string name in values) {
            RegistryValueKind kind;
            if (!key.Kinds.TryGetValue(name, out kind) || kind != RegistryValueKind.String) return false;
            if (!(key.Values[name] is string)) return false;
        }
        return true;
    }

    private static bool HasText(RegistryNode key, string name, string expected)
    {
        object value;
        return key.Values.TryGetValue(name, out value) && String.Equals(value as string, expected, StringComparison.Ordinal);
    }

    private static RegistryNode Child(RegistryNode key, string name)
    {
        RegistryNode child;
        return key.Keys.TryGetValue(name, out child) ? child : null;
    }

    // The exact key Madang wrote for this folder: madang{"", "URL Protocol"}
    // with DefaultIcon{""} and shell\open\command{""}, every value REG_SZ,
    // nothing else at any level, and Madang's own command.
    internal static bool OwnedScheme(RegistryNode key, string destination)
    {
        if (!Shape(key, new[] { "DefaultIcon", "shell" }, new[] { "", "URL Protocol" }) ||
            !HasText(key, "", "URL:Madang settings") || !HasText(key, "URL Protocol", "")) return false;
        RegistryNode icon = Child(key, "DefaultIcon");
        if (!Shape(icon, new string[0], new[] { "" }) || !HasText(icon, "", SchemeIcon(destination))) return false;
        RegistryNode shell = Child(key, "shell");
        if (!Shape(shell, new[] { "open" }, new string[0])) return false;
        RegistryNode open = Child(shell, "open");
        if (!Shape(open, new[] { "command" }, new string[0])) return false;
        RegistryNode command = Child(open, "command");
        return Shape(command, new string[0], new[] { "" }) &&
            HasText(command, "", SchemeCommand(destination));
    }

    // ---- Reading the real system ---------------------------------------------

    // Reads at most depth levels below key and at most a few entries per key;
    // anything bigger cannot be Madang's and is only marked Truncated.
    internal static RegistryNode ReadNode(RegistryKey key, int depth)
    {
        var node = new RegistryNode();
        string[] values = key.GetValueNames();
        string[] keys = key.GetSubKeyNames();
        if (values.Length > 4 || keys.Length > 4) { node.Truncated = true; return node; }
        foreach (string name in values) {
            node.Kinds[name] = key.GetValueKind(name);
            node.Values[name] = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
        }
        if (keys.Length > 0 && depth <= 0) { node.Truncated = true; return node; }
        foreach (string name in keys) {
            using (RegistryKey child = key.OpenSubKey(name, false)) {
                if (child == null) { node.Truncated = true; continue; }
                node.Keys[name] = ReadNode(child, depth - 1);
            }
        }
        return node;
    }

    private static void FreeCom(object item)
    {
        if (item != null && Marshal.IsComObject(item)) Marshal.FinalReleaseComObject(item);
    }

    private sealed class Shortcuts : IDisposable
    {
        private object shell;

        private dynamic Shell
        {
            get
            {
                if (shell == null) shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
                return shell;
            }
        }

        public ShortcutState Inspect(string path, string destination, string expected)
        {
            FileAttributes attributes;
            try { attributes = File.GetAttributes(path); }
            catch (FileNotFoundException) { return ShortcutState.Missing; }
            catch (DirectoryNotFoundException) { return ShortcutState.Missing; }
            if (!PlainFile(attributes)) return ShortcutState.Foreign;
            dynamic link = Shell.CreateShortcut(path);
            try {
                return OwnsShortcut((string)link.TargetPath, (string)link.Arguments, destination, expected)
                    ? ShortcutState.Owned : ShortcutState.Foreign;
            } finally {
                FreeCom((object)link);
            }
        }

        public void Create(string path, string destination, string arguments)
        {
            string exe = LauncherPath(destination);
            dynamic link = Shell.CreateShortcut(path);
            try {
                link.TargetPath = exe;
                link.Arguments = arguments;
                link.WorkingDirectory = destination;
                link.IconLocation = exe + ",0";
                link.Save();
            } finally {
                FreeCom((object)link);
            }
        }

        public void Dispose()
        {
            FreeCom(shell);
            shell = null;
        }
    }

    private static string LinkFolder(Environment.SpecialFolder kind, bool create)
    {
        try {
            string folder = Environment.GetFolderPath(kind,
                create ? Environment.SpecialFolderOption.Create : Environment.SpecialFolderOption.DoNotVerify);
            if (String.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return null;
            for (var dir = new DirectoryInfo(folder); dir != null; dir = dir.Parent)
                if (IsLink(dir)) return null;
            return folder;
        } catch (Exception) {
            return null;
        }
    }

    private static void Ensure(Shortcuts links, string path, string destination, string arguments, List<string> warnings)
    {
        try {
            ShortcutState state = links.Inspect(path, destination, arguments);
            if (state == ShortcutState.Owned) return;
            if (state == ShortcutState.Foreign) {
                warnings.Add(String.Format(TextFor(
                    "Another file already uses this shortcut name, so Setup left it unchanged:\n{0}",
                    "같은 이름의 다른 바로 가기가 있어 그대로 두었습니다.\n{0}"), path));
                return;
            }
            links.Create(path, destination, arguments);
            if (links.Inspect(path, destination, arguments) != ShortcutState.Owned) throw new IOException();
        } catch (Exception) {
            warnings.Add(String.Format(TextFor("Madang couldn't create this shortcut:\n{0}",
                "마당 바로 가기를 만들지 못했습니다.\n{0}"), path));
        }
    }

    private static void Drop(Shortcuts links, string path, string destination, string arguments, List<string> warnings)
    {
        try {
            ShortcutState state = links.Inspect(path, destination, arguments);
            if (state == ShortcutState.Missing) return;
            if (state == ShortcutState.Foreign) {
                warnings.Add(String.Format(TextFor(
                    "This shortcut doesn't belong to this Madang installation, so Setup left it in place:\n{0}",
                    "이 마당 설치본의 바로 가기가 아니어서 그대로 두었습니다.\n{0}"), path));
                return;
            }
            File.Delete(path);
        } catch (Exception) {
            warnings.Add(String.Format(TextFor("Madang couldn't remove this shortcut:\n{0}",
                "마당 바로 가기를 지우지 못했습니다.\n{0}"), path));
        }
    }

    // Deletes HKCU\Software\Classes\madang only when it is exactly Madang's.
    // Keys go bottom-up with DeleteSubKey, which refuses a key that gained a
    // subkey after the check. The machine hive and UserChoice are never touched.
    private static void DropScheme(string destination, List<string> warnings)
    {
        try {
            using (RegistryKey classes = Registry.CurrentUser.OpenSubKey(ClassesPath, true)) {
                if (classes == null) return;
                RegistryNode node;
                using (RegistryKey scheme = classes.OpenSubKey(SchemeName, false)) {
                    if (scheme == null) return;
                    node = ReadNode(scheme, 3);
                }
                if (!OwnedScheme(node, destination)) {
                    warnings.Add(TextFor(
                        "The madang:// link registration was changed or belongs to another app, so Setup left it in place.",
                        "madang:// 링크 등록이 바뀌었거나 다른 프로그램의 것이어서 그대로 두었습니다."));
                    return;
                }
                classes.DeleteSubKey(SchemeName + @"\shell\open\command", false);
                classes.DeleteSubKey(SchemeName + @"\shell\open", false);
                classes.DeleteSubKey(SchemeName + @"\shell", false);
                classes.DeleteSubKey(SchemeName + @"\DefaultIcon", false);
                classes.DeleteSubKey(SchemeName, false);
            }
        } catch (Exception) {
            warnings.Add(TextFor("Madang couldn't remove its madang:// link registration.",
                "마당의 madang:// 링크 등록을 지우지 못했습니다."));
        }
    }

    // ---- Entry points used by Setup ------------------------------------------

    // True when the sign-in shortcut exists and is exactly this installation's.
    private static bool StartsAtLogin(string destination)
    {
        string folder = LinkFolder(Environment.SpecialFolder.Startup, false);
        if (folder == null) return false;
        try {
            using (var links = new Shortcuts())
                return links.Inspect(Path.Combine(folder, HostShortcutName), destination, BackgroundArguments) ==
                    ShortcutState.Owned;
        } catch (Exception) {
            return false;
        }
    }

    // Adds the Start menu shortcuts and sets the sign-in shortcut (startup null
    // leaves it as it is), or with remove removes every Madang-owned shortcut
    // and the exact madang:// registration. Returns warnings joined by blank
    // lines, or null when everything was done.
    private static string ApplyLinks(string destination, bool remove, bool? startup)
    {
        var warnings = new List<string>();
        using (var links = new Shortcuts()) {
            string programs = LinkFolder(Environment.SpecialFolder.Programs, !remove);
            bool addStartup = !remove && startup == true;
            string login = remove || startup.HasValue ? LinkFolder(Environment.SpecialFolder.Startup, addStartup) : null;
            if (remove) {
                if (programs != null) {
                    Drop(links, Path.Combine(programs, HostShortcutName), destination, OpenArguments, warnings);
                    Drop(links, Path.Combine(programs, SettingsShortcutName), destination, SettingsArguments, warnings);
                }
                if (login != null)
                    Drop(links, Path.Combine(login, HostShortcutName), destination, BackgroundArguments, warnings);
                DropScheme(destination, warnings);
            } else {
                if (programs == null) {
                    warnings.Add(TextFor("Windows couldn't find the Start menu folder, so Madang didn't add its shortcuts.",
                        "시작 메뉴 폴더를 찾을 수 없어 마당 바로 가기를 만들지 못했습니다."));
                } else {
                    Ensure(links, Path.Combine(programs, HostShortcutName), destination, OpenArguments, warnings);
                    Ensure(links, Path.Combine(programs, SettingsShortcutName), destination, SettingsArguments, warnings);
                }
                if (addStartup) {
                    if (login == null)
                        warnings.Add(TextFor("Windows couldn't find the Startup folder, so Madang won't start at sign-in.",
                            "시작프로그램 폴더를 찾을 수 없어 로그인할 때 마당이 시작되지 않습니다."));
                    else
                        Ensure(links, Path.Combine(login, HostShortcutName), destination, BackgroundArguments, warnings);
                } else if (startup == false && login != null) {
                    Drop(links, Path.Combine(login, HostShortcutName), destination, BackgroundArguments, warnings);
                }
            }
        }
        return warnings.Count == 0 ? null : String.Join("\n\n", warnings);
    }
}
