using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

[assembly: AssemblyTitle("Публикатор")]
[assembly: AssemblyDescription("Публикатор для ВКонтакте, Одноклассников, MAX и Дзена")]
[assembly: AssemblyProduct("Публикатор")]
[assembly: AssemblyCompany("Артур Рашитов")]
[assembly: AssemblyCopyright("© Артур Рашитов, 2026")]
[assembly: AssemblyVersion("1.1.6.0")]
[assembly: AssemblyFileVersion("1.1.6.0")]

internal sealed class ReleaseInfo
{
    public string Version;
    public string AppUrl;
    public long AppSize;
    public string NodeUrl;
    public string PageUrl;
}

internal static class Program
{
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetConsoleOutputCP(uint codePage);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetConsoleCP(uint codePage);

    private const string RepoOwner = "ModSeS";
    private const string RepoName = "post-publisher";
    private const string AppAssetName = "post-publisher-app.zip";
    private const string NodeAssetName = "node-win-x64.zip";
    private const string FallbackNodeUrl =
        "https://nodejs.org/dist/v22.11.0/node-v22.11.0-win-x64.zip";

    private static string root;
    private static string appDir;
    private static string nodeDir;
    private static string dataDir;
    private static string tempDir;

    private static int Main(string[] args)
    {
        try
        {
            SetConsoleOutputCP(65001);
            SetConsoleCP(65001);
        }
        catch
        {
            // не удалось переключить кодовую страницу консоли
        }

        try
        {
            Console.OutputEncoding = Encoding.UTF8;
        }
        catch
        {
            // консоль может не поддерживать UTF-8 — не критично
        }

        try
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        }
        catch
        {
            // старая версия .NET — оставляем протоколы по умолчанию
        }

        root = Environment.GetEnvironmentVariable("PUBLISHER_HOME");
        if (string.IsNullOrEmpty(root))
        {
            root = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "PostPublisher");
        }
        root = Path.GetFullPath(root);
        MigrateLegacyData();
        appDir = Path.Combine(root, "app");
        nodeDir = Path.Combine(root, "node");
        dataDir = Path.Combine(root, "data");
        tempDir = Path.Combine(root, "temp");

        try
        {
            Directory.CreateDirectory(root);
            Directory.CreateDirectory(dataDir);
            Directory.CreateDirectory(tempDir);
        }
        catch (Exception error)
        {
            Console.WriteLine();
            Console.WriteLine("  Не удалось создать папку программы:");
            Console.WriteLine("  " + root);
            Console.WriteLine("  " + error.Message);
            Pause();
            return 1;
        }

        try
        {
            Console.Title = "Публикатор";
        }
        catch
        {
            // заголовок окна не критичен
        }

        string installed = ReadAppVersion();

        Console.WriteLine();
        Console.WriteLine("  Публикатор");
        Console.WriteLine("  Разработчик: Артур Рашитов, 2026");
        Console.WriteLine();

        ReleaseInfo release = null;
        try
        {
            Console.WriteLine("  Проверяем обновления на GitHub…");
            release = FetchLatestRelease();
        }
        catch (Exception error)
        {
            Console.WriteLine("  Не удалось проверить обновления: " + error.Message);
        }

        if (release != null)
        {
            string target = NormalizeVersion(release.Version);
            if (string.IsNullOrEmpty(installed) || CompareVersions(target, installed) > 0)
            {
                Console.WriteLine("  Доступна версия " + target + ".");
                try
                {
                    InstallApp(release);
                    installed = target;
                    Console.WriteLine("  Версия " + target + " установлена.");
                }
                catch (Exception error)
                {
                    Console.WriteLine("  Не удалось обновить программу: " + error.Message);
                    if (string.IsNullOrEmpty(installed))
                    {
                        Console.WriteLine();
                        Console.WriteLine("  Проверьте интернет и запустите файл снова.");
                        Pause();
                        return 1;
                    }
                    Console.WriteLine("  Запускаем установленную версию " + installed + ".");
                }
            }
            else
            {
                Console.WriteLine("  Установлена последняя версия " + installed + ".");
            }
        }
        else if (string.IsNullOrEmpty(installed))
        {
            Console.WriteLine();
            Console.WriteLine("  Нет связи с GitHub, а программа ещё не установлена.");
            Console.WriteLine("  Проверьте интернет и запустите файл снова.");
            Pause();
            return 1;
        }
        else
        {
            Console.WriteLine("  Запускаем установленную версию " + installed + ".");
        }

        try
        {
            EnsureNode(release);
        }
        catch (Exception error)
        {
            Console.WriteLine();
            Console.WriteLine("  Не удалось подготовить Node.js: " + error.Message);
            Console.WriteLine("  Проверьте интернет и запустите файл снова.");
            Pause();
            return 1;
        }

        try
        {
            CleanTemp();
        }
        catch
        {
            // старые архивы не мешают запуску
        }

        return RunApp(installed);
    }

    // Переносит данные, входы и скачанные браузеры из папки прошлой версии.
    private static void MigrateLegacyData()
    {
        try
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string parent = Path.GetDirectoryName(root);
            List<string> places = new List<string>();
            if (!string.IsNullOrEmpty(parent))
            {
                places.Add(parent);
            }
            if (!string.IsNullOrEmpty(local)
                && !IsInside(root, local)
                && !string.Equals(
                    Path.GetFullPath(local).TrimEnd('\\'),
                    !string.IsNullOrEmpty(parent) ? Path.GetFullPath(parent).TrimEnd('\\') : "",
                    StringComparison.OrdinalIgnoreCase))
            {
                places.Add(local);
            }

            string legacy = FindLegacyRoot(places);
            if (string.IsNullOrEmpty(legacy))
            {
                return;
            }

            bool moved = false;
            if (!Directory.Exists(root))
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(root));
                    Directory.Move(legacy, root);
                    moved = true;
                }
                catch
                {
                    Directory.CreateDirectory(root);
                }
            }

            if (!moved)
            {
                string[] names = new string[] { "data", "app", "node", "browsers" };
                foreach (string name in names)
                {
                    string from = Path.Combine(legacy, name);
                    string to = Path.Combine(root, name);
                    if (!Directory.Exists(from) || Directory.Exists(to))
                    {
                        continue;
                    }
                    try
                    {
                        Directory.Move(from, to);
                        moved = true;
                    }
                    catch
                    {
                        try
                        {
                            CopyDirectory(from, to);
                            moved = true;
                        }
                        catch
                        {
                            // папка занята — остальные всё равно перенесём
                        }
                    }
                }
            }

            if (moved)
            {
                Console.WriteLine("  Данные предыдущей версии перенесены.");
            }
        }
        catch (Exception error)
        {
            Console.WriteLine("  Не удалось перенести данные предыдущей версии: " + error.Message);
        }
    }

    private static string FindLegacyRoot(List<string> places)
    {
        string best = null;
        DateTime bestTime = DateTime.MinValue;
        foreach (string place in places)
        {
            string[] items;
            try
            {
                items = Directory.GetDirectories(place);
            }
            catch
            {
                continue;
            }

            foreach (string item in items)
            {
                string full = Path.GetFullPath(item);
                if (string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                if (!LooksLikeLegacyName(Path.GetFileName(full)))
                {
                    continue;
                }

                bool hasApp = File.Exists(Path.Combine(full, "app", "server.js"));
                bool hasData = Directory.Exists(Path.Combine(full, "data", "browser-profile"))
                    || File.Exists(Path.Combine(full, "data", "config.json"));
                if (!hasApp && !hasData)
                {
                    continue;
                }

                DateTime time;
                try
                {
                    time = Directory.GetLastWriteTimeUtc(full);
                }
                catch
                {
                    time = DateTime.MinValue;
                }
                if (best == null || time > bestTime)
                {
                    best = full;
                    bestTime = time;
                }
            }
        }
        return best;
    }

    private static bool LooksLikeLegacyName(string name)
    {
        if (string.IsNullOrEmpty(name))
        {
            return false;
        }
        if (string.Equals(name, "Publisher", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }
        return name.EndsWith("-Publisher", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsInside(string path, string folder)
    {
        string full = Path.GetFullPath(path).TrimEnd('\\') + "\\";
        string baseFolder = Path.GetFullPath(folder).TrimEnd('\\') + "\\";
        return full.StartsWith(baseFolder, StringComparison.OrdinalIgnoreCase);
    }

    private static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.GetFiles(source))
        {
            File.Copy(file, Path.Combine(destination, Path.GetFileName(file)), true);
        }
        foreach (string directory in Directory.GetDirectories(source))
        {
            CopyDirectory(directory, Path.Combine(destination, Path.GetFileName(directory)));
        }
    }

    private static ReleaseInfo FetchLatestRelease()
    {
        string custom = Environment.GetEnvironmentVariable("PUBLISHER_UPDATE_URL");
        string url = string.IsNullOrEmpty(custom)
            ? "https://api.github.com/repos/" + RepoOwner + "/" + RepoName + "/releases/latest"
            : custom;
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.UserAgent = "PostPublisher";
        request.Accept = "application/vnd.github+json";
        request.Timeout = 8000;
        request.ReadWriteTimeout = 8000;

        string json;
        try
        {
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (StreamReader reader = new StreamReader(
                response.GetResponseStream(),
                Encoding.UTF8))
            {
                json = reader.ReadToEnd();
            }
        }
        catch (WebException error)
        {
            HttpWebResponse response = error.Response as HttpWebResponse;
            if (response != null && (int)response.StatusCode == 404)
            {
                throw new Exception("на GitHub пока нет ни одного релиза");
            }
            if (error.Status == WebExceptionStatus.Timeout)
            {
                throw new Exception("GitHub не ответил вовремя");
            }
            throw new Exception(error.Message);
        }

        Dictionary<string, object> data = Json.Parse(json) as Dictionary<string, object>;
        if (data == null)
        {
            throw new Exception("GitHub вернул неожиданный ответ");
        }

        ReleaseInfo info = new ReleaseInfo();
        info.Version = NormalizeVersion(Json.Str(data, "tag_name"));
        info.PageUrl = Json.Str(data, "html_url");

        List<object> assets = Json.Array(data, "assets");
        if (assets != null)
        {
            foreach (object item in assets)
            {
                Dictionary<string, object> asset = item as Dictionary<string, object>;
                if (asset == null)
                {
                    continue;
                }
                string name = Json.Str(asset, "name");
                string download = Json.Str(asset, "browser_download_url");
                if (name == null || download == null)
                {
                    continue;
                }
                if (string.Equals(name, AppAssetName, StringComparison.OrdinalIgnoreCase))
                {
                    info.AppUrl = download;
                    info.AppSize = Json.Long(asset, "size");
                }
                else if (string.Equals(name, NodeAssetName, StringComparison.OrdinalIgnoreCase))
                {
                    info.NodeUrl = download;
                }
            }
        }

        if (string.IsNullOrEmpty(info.AppUrl))
        {
            throw new Exception("в последнем релизе нет файла " + AppAssetName);
        }
        return info;
    }

    private static void InstallApp(ReleaseInfo release)
    {
        string zip = Path.Combine(tempDir, "app-" + release.Version + ".zip");
        Download(release.AppUrl, zip, "Скачиваем приложение");

        string newDir = Path.Combine(root, "app.new");
        TryDeleteDirectory(newDir);
        ZipFile.ExtractToDirectory(zip, newDir);

        if (!File.Exists(Path.Combine(newDir, "server.js")))
        {
            TryDeleteDirectory(newDir);
            throw new Exception("в архиве нет файла server.js");
        }

        string oldDir = Path.Combine(root, "app.old");
        TryDeleteDirectory(oldDir);

        bool moved = false;
        try
        {
            if (Directory.Exists(appDir))
            {
                Directory.Move(appDir, oldDir);
                moved = true;
            }
            Directory.Move(newDir, appDir);
        }
        catch (Exception error)
        {
            if (moved && !Directory.Exists(appDir))
            {
                try
                {
                    Directory.Move(oldDir, appDir);
                }
                catch
                {
                    // восстановить старую версию не удалось
                }
            }
            throw new Exception(error.Message);
        }

        TryDeleteDirectory(oldDir);
        TryDeleteFile(zip);
    }

    private static void EnsureNode(ReleaseInfo release)
    {
        string nodeExe = Path.Combine(nodeDir, "node.exe");
        if (File.Exists(nodeExe))
        {
            return;
        }

        string url = release != null && !string.IsNullOrEmpty(release.NodeUrl)
            ? release.NodeUrl
            : FallbackNodeUrl;
        string zip = Path.Combine(tempDir, "node.zip");
        Download(url, zip, "Скачиваем Node.js");

        string extract = Path.Combine(tempDir, "node-extract");
        TryDeleteDirectory(extract);
        ZipFile.ExtractToDirectory(zip, extract);

        string found = FindFile(extract, "node.exe");
        if (found == null)
        {
            TryDeleteDirectory(extract);
            throw new Exception("в архиве нет node.exe");
        }

        string source = Path.GetDirectoryName(found);
        TryDeleteDirectory(nodeDir);
        Directory.Move(source, nodeDir);

        TryDeleteDirectory(extract);
        TryDeleteFile(zip);
    }

    private static int RunApp(string version)
    {
        string nodeExe = Path.Combine(nodeDir, "node.exe");
        string launcher = "";
        try
        {
            launcher = Process.GetCurrentProcess().MainModule.FileName;
        }
        catch
        {
            try
            {
                launcher = Assembly.GetExecutingAssembly().Location;
            }
            catch
            {
                launcher = "";
            }
        }

        ProcessStartInfo info = new ProcessStartInfo(nodeExe, "start.js");
        info.WorkingDirectory = appDir;
        info.UseShellExecute = false;
        info.EnvironmentVariables["PUBLISHER_DATA_DIR"] = dataDir;
        info.EnvironmentVariables["PUBLISHER_HOME"] = root;
        info.EnvironmentVariables["PUBLISHER_APP_VERSION"] = version;
        info.EnvironmentVariables["PLAYWRIGHT_BROWSERS_PATH"] =
            Path.Combine(root, "browsers");
        if (!string.IsNullOrEmpty(launcher))
        {
            info.EnvironmentVariables["PUBLISHER_LAUNCHER"] = launcher;
        }
        string path = Environment.GetEnvironmentVariable("PATH");
        info.EnvironmentVariables["PATH"] = nodeDir + ";" + (path ?? "");

        Console.WriteLine();
        Process process;
        try
        {
            process = Process.Start(info);
        }
        catch (Exception error)
        {
            Console.WriteLine("  Не удалось запустить программу: " + error.Message);
            Pause();
            return 1;
        }

        if (process == null)
        {
            Console.WriteLine("  Не удалось запустить программу.");
            Pause();
            return 1;
        }

        process.WaitForExit();
        int code = process.ExitCode;
        if (code != 0)
        {
            Console.WriteLine();
            Console.WriteLine("  Программа остановилась с ошибкой. Смотрите сообщения выше.");
            Pause();
        }
        return code;
    }

    private static void Download(string url, string destination, string label)
    {
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.UserAgent = "PostPublisher";
        request.AllowAutoRedirect = true;
        request.Timeout = 30000;
        request.ReadWriteTimeout = 60000;

        Console.Write("  " + label + "…");

        using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
        using (Stream input = response.GetResponseStream())
        using (FileStream output = new FileStream(
            destination,
            FileMode.Create,
            FileAccess.Write,
            FileShare.None))
        {
            long total = response.ContentLength;
            byte[] buffer = new byte[81920];
            long done = 0;
            int lastPercent = -1;
            int read;
            while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
            {
                output.Write(buffer, 0, read);
                done += read;
                if (total > 0)
                {
                    int percent = (int)(done * 100 / total);
                    if (percent != lastPercent && (percent % 5 == 0 || percent == 100))
                    {
                        lastPercent = percent;
                        Console.Write("\r  " + label + ": " + percent + "%   ");
                    }
                }
            }
        }

        long size = new FileInfo(destination).Length;
        Console.WriteLine(
            "\r  " + label + ": готово, " +
            (size / 1024.0 / 1024.0).ToString("0.0", CultureInfo.InvariantCulture) + " МБ.   ");
    }

    private static string ReadAppVersion()
    {
        try
        {
            string file = Path.Combine(appDir, "package.json");
            if (!File.Exists(file))
            {
                return "";
            }
            string json = File.ReadAllText(file, Encoding.UTF8);
            Match match = Regex.Match(json, "\"version\"\\s*:\\s*\"([^\"]+)\"");
            if (match.Success)
            {
                return NormalizeVersion(match.Groups[1].Value);
            }
        }
        catch
        {
            // версия не читается — считаем, что программа не установлена
        }
        return "";
    }

    private static string NormalizeVersion(string version)
    {
        if (version == null)
        {
            return "";
        }
        string value = version.Trim();
        if (value.StartsWith("v", StringComparison.OrdinalIgnoreCase))
        {
            value = value.Substring(1);
        }
        int cut = value.IndexOfAny(new char[] { '-', '+' });
        if (cut > 0)
        {
            value = value.Substring(0, cut);
        }
        return value;
    }

    private static int CompareVersions(string left, string right)
    {
        int[] a = VersionParts(left);
        int[] b = VersionParts(right);
        int length = Math.Max(a.Length, b.Length);
        for (int i = 0; i < length; i++)
        {
            int va = i < a.Length ? a[i] : 0;
            int vb = i < b.Length ? b[i] : 0;
            if (va != vb)
            {
                return va < vb ? -1 : 1;
            }
        }
        return 0;
    }

    private static int[] VersionParts(string version)
    {
        string[] pieces = NormalizeVersion(version).Split('.');
        List<int> parts = new List<int>();
        foreach (string piece in pieces)
        {
            Match match = Regex.Match(piece, "^\\d+");
            if (!match.Success)
            {
                break;
            }
            parts.Add(int.Parse(match.Value, CultureInfo.InvariantCulture));
        }
        return parts.ToArray();
    }

    private static string FindFile(string directory, string name)
    {
        try
        {
            foreach (string file in Directory.GetFiles(directory, name, SearchOption.AllDirectories))
            {
                return file;
            }
        }
        catch
        {
            // папка недоступна
        }
        return null;
    }

    private static void CleanTemp()
    {
        if (!Directory.Exists(tempDir))
        {
            return;
        }
        foreach (string file in Directory.GetFiles(tempDir))
        {
            TryDeleteFile(file);
        }
        foreach (string directory in Directory.GetDirectories(tempDir))
        {
            TryDeleteDirectory(directory);
        }
    }

    private static void TryDeleteFile(string file)
    {
        try
        {
            if (File.Exists(file))
            {
                File.Delete(file);
            }
        }
        catch
        {
            // файл занят — удалим при следующем запуске
        }
    }

    private static void TryDeleteDirectory(string directory)
    {
        try
        {
            if (Directory.Exists(directory))
            {
                Directory.Delete(directory, true);
            }
        }
        catch
        {
            // папка занята — удалим при следующем запуске
        }
    }

    private static void Pause()
    {
        Console.WriteLine();
        Console.WriteLine("  Нажмите любую клавишу, чтобы закрыть окно…");
        try
        {
            Console.ReadKey(true);
        }
        catch
        {
            // нет консоли — просто выходим
        }
    }
}

internal static class Json
{
    public static object Parse(string text)
    {
        int index = 0;
        return ParseValue(text, ref index);
    }

    public static string Str(Dictionary<string, object> source, string key)
    {
        object value;
        if (source != null && source.TryGetValue(key, out value) && value is string)
        {
            return (string)value;
        }
        return null;
    }

    public static long Long(Dictionary<string, object> source, string key)
    {
        object value;
        if (source != null && source.TryGetValue(key, out value))
        {
            if (value is double)
            {
                return (long)(double)value;
            }
            if (value is long)
            {
                return (long)value;
            }
        }
        return 0;
    }

    public static List<object> Array(Dictionary<string, object> source, string key)
    {
        object value;
        if (source != null && source.TryGetValue(key, out value))
        {
            return value as List<object>;
        }
        return null;
    }

    private static object ParseValue(string text, ref int index)
    {
        SkipWhitespace(text, ref index);
        if (index >= text.Length)
        {
            throw new Exception("Некорректный JSON");
        }
        char current = text[index];
        if (current == '{')
        {
            return ParseObject(text, ref index);
        }
        if (current == '[')
        {
            return ParseArray(text, ref index);
        }
        if (current == '"')
        {
            return ParseString(text, ref index);
        }
        if (current == 't')
        {
            Expect(text, ref index, "true");
            return true;
        }
        if (current == 'f')
        {
            Expect(text, ref index, "false");
            return false;
        }
        if (current == 'n')
        {
            Expect(text, ref index, "null");
            return null;
        }
        return ParseNumber(text, ref index);
    }

    private static Dictionary<string, object> ParseObject(string text, ref int index)
    {
        Dictionary<string, object> result = new Dictionary<string, object>();
        index += 1;
        SkipWhitespace(text, ref index);
        if (index < text.Length && text[index] == '}')
        {
            index += 1;
            return result;
        }
        while (index < text.Length)
        {
            SkipWhitespace(text, ref index);
            if (index >= text.Length || text[index] != '"')
            {
                throw new Exception("Некорректный JSON");
            }
            string key = ParseString(text, ref index);
            SkipWhitespace(text, ref index);
            if (index >= text.Length || text[index] != ':')
            {
                throw new Exception("Некорректный JSON");
            }
            index += 1;
            result[key] = ParseValue(text, ref index);
            SkipWhitespace(text, ref index);
            if (index < text.Length && text[index] == ',')
            {
                index += 1;
                continue;
            }
            if (index < text.Length && text[index] == '}')
            {
                index += 1;
                return result;
            }
            throw new Exception("Некорректный JSON");
        }
        throw new Exception("Некорректный JSON");
    }

    private static List<object> ParseArray(string text, ref int index)
    {
        List<object> result = new List<object>();
        index += 1;
        SkipWhitespace(text, ref index);
        if (index < text.Length && text[index] == ']')
        {
            index += 1;
            return result;
        }
        while (index < text.Length)
        {
            result.Add(ParseValue(text, ref index));
            SkipWhitespace(text, ref index);
            if (index < text.Length && text[index] == ',')
            {
                index += 1;
                continue;
            }
            if (index < text.Length && text[index] == ']')
            {
                index += 1;
                return result;
            }
            throw new Exception("Некорректный JSON");
        }
        throw new Exception("Некорректный JSON");
    }

    private static string ParseString(string text, ref int index)
    {
        StringBuilder builder = new StringBuilder();
        index += 1;
        while (index < text.Length)
        {
            char current = text[index];
            index += 1;
            if (current == '"')
            {
                return builder.ToString();
            }
            if (current == '\\')
            {
                if (index >= text.Length)
                {
                    break;
                }
                char escape = text[index];
                index += 1;
                switch (escape)
                {
                    case '"': builder.Append('"'); break;
                    case '\\': builder.Append('\\'); break;
                    case '/': builder.Append('/'); break;
                    case 'b': builder.Append('\b'); break;
                    case 'f': builder.Append('\f'); break;
                    case 'n': builder.Append('\n'); break;
                    case 'r': builder.Append('\r'); break;
                    case 't': builder.Append('\t'); break;
                    case 'u':
                        if (index + 4 <= text.Length)
                        {
                            string hex = text.Substring(index, 4);
                            index += 4;
                            builder.Append((char)Convert.ToInt32(hex, 16));
                        }
                        break;
                    default:
                        builder.Append(escape);
                        break;
                }
            }
            else
            {
                builder.Append(current);
            }
        }
        throw new Exception("Некорректная строка в JSON");
    }

    private static double ParseNumber(string text, ref int index)
    {
        int start = index;
        while (index < text.Length)
        {
            char current = text[index];
            bool allowed =
                (current >= '0' && current <= '9') ||
                current == '-' ||
                current == '+' ||
                current == '.' ||
                current == 'e' ||
                current == 'E';
            if (!allowed)
            {
                break;
            }
            index += 1;
        }
        if (start == index)
        {
            throw new Exception("Некорректное число в JSON");
        }
        return double.Parse(
            text.Substring(start, index - start),
            CultureInfo.InvariantCulture);
    }

    private static void Expect(string text, ref int index, string word)
    {
        if (string.CompareOrdinal(text, index, word, 0, word.Length) != 0)
        {
            throw new Exception("Некорректный JSON");
        }
        index += word.Length;
    }

    private static void SkipWhitespace(string text, ref int index)
    {
        while (index < text.Length && char.IsWhiteSpace(text[index]))
        {
            index += 1;
        }
    }
}
