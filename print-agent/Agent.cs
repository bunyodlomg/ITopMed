// ITop Med Printer: a small Windows tray program that lets the ITop Med website print without the
// browser's print window. The page sends the finished paper (HTML, with its styles) to
// http://127.0.0.1:17653; this program lays it out with Microsoft Edge (part of Windows) and prints:
//   * receipts and tickets: as a picture in ESC/POS to a roll printer (Xprinter and alike, 80 / 58 mm), then cuts;
//   * A4 papers: through the printer's ordinary Windows driver.
// Every alphabet prints correctly, because the printer gets a picture, not text in its own code page.
//
// Safety: listens on this computer only (127.0.0.1); every request must come from a website the person
// allowed in a Windows window (the official site is allowed from the start); the Host header is checked
// (DNS rebinding); papers are laid out with scripts and network access switched off, and the temporary
// files are deleted at once. Nothing about a paper is ever written to a log.
//
// Built by scripts/package/print-agent.ts with the C# 5 compiler that ships with Windows: keep to C# 5.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Printing;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("ITop Med Printer")]
[assembly: AssemblyProduct("ITop Med Printer")]
[assembly: AssemblyCompany("ITop Med")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace ITopMed
{
    /// <summary>What this computer prints on. Kept in settings.json.</summary>
    public class Settings
    {
        public string receiptPrinter { get; set; }
        /// <summary>"80", "58" (roll) or "a4" (receipts on an ordinary printer).</summary>
        public string receiptPaper { get; set; }
        public bool cut { get; set; }
        public string sheetPrinter { get; set; }
        public List<string> origins { get; set; }

        public Settings()
        {
            receiptPaper = "80";
            cut = true;
            origins = new List<string>();
        }
    }

    /// <summary>A refusal the website can explain to the user (its code is a message key there).</summary>
    public class AgentException : Exception
    {
        public readonly string Code;
        /// <summary>A technical code for support (a Windows error number); never anything from the paper.</summary>
        public readonly string Detail;
        public AgentException(string code, string detail = null) : base(code) { Code = code; Detail = detail; }
    }

    static class Program
    {
        public const int Version = 3;
        const string Official = "https://itopmed.itoppos.uz";
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string RunName = "ITopMedPrinter";
        const int MaxBody = 32 * 1024 * 1024;

        static readonly string Home = Environment.GetEnvironmentVariable("ITM_PRINT_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ITopMedPrinter");
        static readonly int Port = int.Parse(Environment.GetEnvironmentVariable("ITM_PRINT_PORT") ?? "17653");
        /// <summary>Testing: papers are saved as pictures in this folder instead of being printed.</summary>
        static readonly string DryRun = Environment.GetEnvironmentVariable("ITM_PRINT_DRYRUN");
        static readonly bool Portable = Environment.GetEnvironmentVariable("ITM_PRINT_HOME") != null;

        static readonly object SettingsLock = new object();
        static readonly object PrintLock = new object();
        static Settings settings;
        static Form ui;
        /// <summary>This Windows has no PDF reader of its own (some cut-down editions); set when that is found out, or for testing.</summary>
        static volatile bool noPdf = Environment.GetEnvironmentVariable("ITM_PRINT_NO_PDF") != null;
        static int asking;
        /// <summary>What this request is doing, so that a failure says where it happened.</summary>
        [ThreadStatic] static string step;
        static readonly Dictionary<string, DateTime> refused = new Dictionary<string, DateTime>();

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Directory.CreateDirectory(Home);
            if (!Portable && InstallSelf()) return;

            var quit = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\ITopMedPrinterQuit" + Port);
            using (var only = new Mutex(false, @"Local\ITopMedPrinter" + Port))
            {
                if (!Acquire(only, 0)) return; // already running
                Clean();
                settings = Load();
                var listener = new TcpListener(IPAddress.Loopback, Port);
                listener.ExclusiveAddressUse = true;
                try { listener.Start(); }
                catch (SocketException)
                {
                    MessageBox.Show("Port " + Port + " band: boshqa dastur uni ishlatyapti. Kompyuterni qayta yoqib ko'ring.", "ITop Med Printer", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                KeepPrivate(listener.Server);
                ui = new Form { ShowInTaskbar = false, TopMost = true };
                IntPtr handle = ui.Handle; // created on this thread, so other threads can ask questions through it
                new Thread(() => Accept(listener)) { IsBackground = true }.Start();
                new Thread(() => { quit.WaitOne(); ui.BeginInvoke((Action)Application.Exit); }) { IsBackground = true }.Start();
                using (var tray = Tray())
                {
                    Application.Run();
                    tray.Visible = false;
                }
                listener.Stop();
                // A paper being printed is finished first.
                if (Monitor.TryEnter(PrintLock, 45000)) Monitor.Exit(PrintLock);
                only.ReleaseMutex();
                GC.KeepAlive(handle);
            }
        }

        static bool Acquire(Mutex m, int ms)
        {
            try { return m.WaitOne(ms); }
            catch (AbandonedMutexException) { return true; }
        }

        // ───────────── Installation: copies itself to a fixed place and starts with Windows ─────────────

        /// <summary>True when this was the downloaded file: the installed copy has been started instead.</summary>
        static bool InstallSelf()
        {
            string me = Application.ExecutablePath;
            string target = Path.Combine(Home, "ITopMed-Printer.exe");
            if (string.Equals(Path.GetFullPath(me), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase)) return false;
            // An older copy that is running makes room (update = run the new file).
            EventWaitHandle running;
            if (EventWaitHandle.TryOpenExisting(@"Local\ITopMedPrinterQuit" + Port, out running)) { running.Set(); running.Dispose(); }
            for (int i = 0; ; i++)
            {
                try { File.Copy(me, target, true); break; }
                catch (Exception e)
                {
                    if (!(e is IOException) && !(e is UnauthorizedAccessException)) throw;
                    if (i >= 60)
                    {
                        MessageBox.Show("Dasturni o'rnatib bo'lmadi: eski nusxasi hali ishlayapti. Kompyuterni qayta yoqib, yana urinib ko'ring.", "ITop Med Printer", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return true;
                    }
                    Thread.Sleep(250);
                }
            }
            SetAutostart(true);
            Process.Start(new ProcessStartInfo(target) { UseShellExecute = false, WorkingDirectory = Home });
            MessageBox.Show("ITop Med Printer o'rnatildi va ishlayapti (soat yonidagi belgi).\n\nEndi saytdagi \"Printerlar\" sahifasiga qayting va \"Ulash\" tugmasini bosing.", "ITop Med Printer", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return true;
        }

        static bool Autostart()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue(RunName) != null;
        }

        static void SetAutostart(bool on)
        {
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (on) k.SetValue(RunName, "\"" + Path.Combine(Home, "ITopMed-Printer.exe") + "\"");
                else k.DeleteValue(RunName, false);
            }
        }

        static NotifyIcon Tray()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add(new ToolStripMenuItem("ITop Med Printer ishlayapti") { Enabled = false });
            menu.Items.Add(new ToolStripSeparator());
            if (!Portable)
            {
                var auto = new ToolStripMenuItem("Windows bilan birga ishga tushsin") { CheckOnClick = true, Checked = Autostart() };
                auto.CheckedChanged += (s, e) => SetAutostart(auto.Checked);
                menu.Items.Add(auto);
            }
            menu.Items.Add("Ruxsat berilgan saytlarni tozalash", null, (s, e) =>
            {
                lock (SettingsLock) { settings.origins.Clear(); Save(); }
            });
            menu.Items.Add("Chiqish", null, (s, e) => Application.Exit());
            return new NotifyIcon
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                Text = "ITop Med Printer",
                ContextMenuStrip = menu,
                Visible = true
            };
        }

        // ───────────── Settings ─────────────

        static string SettingsFile { get { return Path.Combine(Home, "settings.json"); } }

        static Settings Load()
        {
            Settings s = null;
            try { s = new JavaScriptSerializer().Deserialize<Settings>(File.ReadAllText(SettingsFile, Encoding.UTF8)); }
            catch (Exception) { /* first start, or a damaged file: start again with the defaults */ }
            if (s == null)
            {
                s = new Settings();
                Guess(s);
            }
            if (s.origins == null) s.origins = new List<string>();
            return s;
        }

        static void Save()
        {
            File.WriteAllText(SettingsFile + ".new", new JavaScriptSerializer().Serialize(settings), new UTF8Encoding(false));
            if (File.Exists(SettingsFile)) File.Replace(SettingsFile + ".new", SettingsFile, null);
            else File.Move(SettingsFile + ".new", SettingsFile);
        }

        static readonly Regex Roll = new Regex(@"\bXP[- ]?\d|\bPOS|58\s*mm|80\s*mm|thermal|receipt|\bRP-?\d|\bTM-", RegexOptions.IgnoreCase);
        static readonly Regex Virtual = new Regex("PDF|XPS|OneNote|Fax|Send To", RegexOptions.IgnoreCase);

        /// <summary>First start: a receipt printer by its name, and an ordinary one (the Windows default if it is one).</summary>
        static void Guess(Settings s)
        {
            var off = OfflinePrinters();
            var all = Names().Where(n => !Virtual.IsMatch(n)).OrderBy(n => off.Contains(n) ? 1 : 0).ToList();
            s.receiptPrinter = all.FirstOrDefault(n => Roll.IsMatch(n));
            if (s.receiptPrinter != null && s.receiptPrinter.Contains("58")) s.receiptPaper = "58";
            string def = new PrinterSettings().PrinterName;
            s.sheetPrinter = all.FirstOrDefault(n => n == def && !Roll.IsMatch(n)) ?? all.FirstOrDefault(n => !Roll.IsMatch(n));
        }

        static List<string> Names() { return PrinterSettings.InstalledPrinters.Cast<string>().ToList(); }

        /// <summary>Printers Windows believes are switched off or unplugged.</summary>
        static HashSet<string> OfflinePrinters()
        {
            var off = new HashSet<string>();
            try
            {
                using (var q = new ManagementObjectSearcher("SELECT Name, WorkOffline FROM Win32_Printer"))
                    foreach (ManagementObject p in q.Get())
                        if (p["WorkOffline"] is bool && (bool)p["WorkOffline"]) off.Add((string)p["Name"]);
            }
            catch (ManagementException) { /* not known: treated as on */ }
            catch (COMException) { }
            return off;
        }

        // ───────────── HTTP on 127.0.0.1 ─────────────

        [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);
        /// <summary>The browser started for the layout must not inherit the connection: it would keep the port busy after this program ends.</summary>
        static void KeepPrivate(Socket s) { SetHandleInformation(s.Handle, 1, 0); }

        static void Accept(TcpListener listener)
        {
            while (true)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); }
                catch (SocketException) { return; }
                catch (ObjectDisposedException) { return; }
                KeepPrivate(c.Client);
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    using (c)
                    {
                        // Nothing that goes wrong with one connection may stop the program.
                        try { Serve(c); }
                        catch (Exception) { }
                    }
                });
            }
        }

        static void Serve(TcpClient c)
        {
            c.ReceiveTimeout = 15000;
            c.SendTimeout = 15000;
            Stream net = new BufferedStream(c.GetStream(), 65536);
            string request = ReadLine(net);
            if (request == null) return;
            string[] parts = request.Split(' ');
            if (parts.Length < 3) return;
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (string line; !string.IsNullOrEmpty(line = ReadLine(net)); )
            {
                int colon = line.IndexOf(':');
                if (headers.Count >= 100) return;
                if (colon > 0) headers[line.Substring(0, colon).Trim()] = line.Substring(colon + 1).Trim();
            }
            string method = parts[0], path = parts[1].Split('?')[0];
            string host, origin, length;
            headers.TryGetValue("Host", out host);
            headers.TryGetValue("Origin", out origin);
            headers.TryGetValue("Content-Length", out length);
            origin = CleanOrigin(origin);

            // A website whose name was pointed at 127.0.0.1 (DNS rebinding) sends its own name as Host.
            if (host != "127.0.0.1:" + Port && host != "localhost:" + Port) { Reply(net, 403, null, Error("host")); return; }
            if (origin == null) { Reply(net, 403, null, Error("origin")); return; }
            if (method == "OPTIONS") { Reply(net, 204, origin, null); return; }

            object answer;
            int status = 200;
            step = path == "/settings" ? "settings" : "request";
            try
            {
                bool allowed = Allowed(origin);
                if (method == "GET" && path == "/status") answer = allowed ? Status() : Closed();
                else if (method != "POST") { status = 404; answer = Error("unknown"); }
                else
                {
                    int n;
                    if (!int.TryParse(length, out n) || n < 0) throw new AgentException("bad_request");
                    if (n > MaxBody) throw new AgentException("too_big");
                    // Only a website the person allowed may make this program read (and keep) a large message.
                    if (!allowed && n > 1024) { Reply(net, 403, origin, Error("not_allowed")); return; }
                    var body = new byte[n];
                    for (int at = 0; at < n; )
                    {
                        int got = net.Read(body, at, n - at);
                        if (got <= 0) return;
                        at += got;
                    }
                    if (path == "/pair") answer = allowed || Ask(origin) ? Status() : Closed();
                    else if (!allowed) { status = 403; answer = Error("not_allowed"); }
                    else
                    {
                        var json = new JavaScriptSerializer { MaxJsonLength = MaxBody };
                        var data = json.DeserializeObject(Encoding.UTF8.GetString(body)) as Dictionary<string, object>;
                        if (data == null) throw new AgentException("bad_request");
                        if (path == "/settings") answer = Change(data);
                        else if (path == "/print") answer = Print(data);
                        else { status = 404; answer = Error("unknown"); }
                    }
                }
            }
            catch (AgentException e) { status = 422; answer = Error(e.Code, e.Detail); }
            catch (ArgumentException e) { status = 400; answer = Error("bad_request", Describe(e)); }
            catch (Exception e) { status = 500; answer = Error("failed", Describe(e)); }
            Reply(net, status, origin, answer);
        }

        static string ReadLine(Stream s)
        {
            var b = new StringBuilder();
            for (int ch; (ch = s.ReadByte()) >= 0; )
            {
                if (ch == '\n') return b.ToString().TrimEnd('\r');
                if (b.Length > 8192) throw new IOException("header too long");
                b.Append((char)ch);
            }
            return null;
        }

        static void Reply(Stream net, int status, string origin, object answer)
        {
            byte[] body = answer == null ? new byte[0] : Encoding.UTF8.GetBytes(new JavaScriptSerializer { MaxJsonLength = MaxBody }.Serialize(answer));
            var h = new StringBuilder();
            h.Append("HTTP/1.1 ").Append(status).Append(" X\r\nConnection: close\r\nCache-Control: no-store\r\nVary: Origin\r\nX-Content-Type-Options: nosniff\r\n");
            h.Append("Content-Type: application/json; charset=utf-8\r\nContent-Length: ").Append(body.Length).Append("\r\n");
            if (origin != null)
            {
                h.Append("Access-Control-Allow-Origin: ").Append(origin).Append("\r\n");
                h.Append("Access-Control-Allow-Methods: GET, POST\r\nAccess-Control-Allow-Headers: Content-Type\r\n");
                h.Append("Access-Control-Allow-Private-Network: true\r\nAccess-Control-Max-Age: 600\r\n");
            }
            h.Append("\r\n");
            byte[] head = Encoding.ASCII.GetBytes(h.ToString());
            net.Write(head, 0, head.Length);
            net.Write(body, 0, body.Length);
            net.Flush();
        }

        static object Error(string code, string detail = null) { return new Dictionary<string, object> { { "ok", false }, { "error", code }, { "detail", detail ?? "" } }; }

        /// <summary>Where it failed, the kind of error and its Windows number. Not the message: it may hold file paths.</summary>
        static string Describe(Exception e)
        {
            var windows = e as Win32Exception;
            return step + " " + e.GetType().Name + " " + (windows != null ? windows.NativeErrorCode.ToString() : "0x" + e.HResult.ToString("X8"));
        }
        static object Closed() { return new Dictionary<string, object> { { "app", "itopmed-printer" }, { "version", Version }, { "allowed", false } }; }

        static object Status()
        {
            var off = OfflinePrinters();
            lock (SettingsLock)
                return new Dictionary<string, object> {
                    { "app", "itopmed-printer" }, { "version", Version }, { "allowed", true },
                    { "printers", Names().Select(n => new Dictionary<string, object> { { "name", n }, { "offline", off.Contains(n) } }).ToList() },
                    { "receiptPrinter", settings.receiptPrinter ?? "" }, { "receiptPaper", settings.receiptPaper },
                    { "cut", settings.cut }, { "sheetPrinter", settings.sheetPrinter ?? "" }
                };
        }

        // ───────────── Which websites may print ─────────────

        static string CleanOrigin(string o)
        {
            return o != null && o.Length <= 200 && Regex.IsMatch(o, @"\Ahttps?://[A-Za-z0-9.\-\[\]:]+\z") ? o.ToLowerInvariant() : null;
        }

        static bool Allowed(string origin)
        {
            if (origin == Official) return true;
            lock (SettingsLock) return settings.origins.Contains(origin);
        }

        /// <summary>Asks the person at this computer. One question at a time; a refused site waits a minute.</summary>
        static bool Ask(string origin)
        {
            DateTime at;
            lock (refused) if (refused.TryGetValue(origin, out at) && DateTime.UtcNow - at < TimeSpan.FromMinutes(1)) return false;
            if (Interlocked.Exchange(ref asking, 1) == 1) return false;
            try
            {
                var yes = (bool)ui.Invoke((Func<bool>)(() => MessageBox.Show(ui,
                    "Bu sayt shu kompyuterdagi printerlardan chop etmoqchi:\n\n" + origin + "\n\nRuxsat berilsinmi? Faqat klinikangizning ITop Med manziliga ruxsat bering.",
                    "ITop Med Printer", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes));
                if (!yes) { lock (refused) refused[origin] = DateTime.UtcNow; return false; }
                lock (SettingsLock) { if (!settings.origins.Contains(origin)) settings.origins.Add(origin); Save(); }
                return true;
            }
            finally { Interlocked.Exchange(ref asking, 0); }
        }

        static string Text(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) ? v as string ?? "" : "";
        }

        static object Change(Dictionary<string, object> d)
        {
            var names = Names();
            string receipt = Text(d, "receiptPrinter"), sheet = Text(d, "sheetPrinter"), paper = Text(d, "receiptPaper");
            if ((receipt != "" && !names.Contains(receipt)) || (sheet != "" && !names.Contains(sheet))) throw new AgentException("printer_missing");
            if (paper != "80" && paper != "58" && paper != "a4") throw new AgentException("bad_request");
            object cut;
            d.TryGetValue("cut", out cut);
            lock (SettingsLock)
            {
                settings.receiptPrinter = receipt;
                settings.sheetPrinter = sheet;
                settings.receiptPaper = paper;
                settings.cut = cut is bool && (bool)cut;
                Save();
            }
            return Status();
        }

        // ───────────── Printing ─────────────

        static object Print(Dictionary<string, object> d)
        {
            string html = Text(d, "html");
            bool receipt = Text(d, "kind") == "receipt";
            if (html == "") throw new AgentException("bad_request");
            string printer, paper;
            bool cut;
            lock (SettingsLock)
            {
                printer = receipt ? settings.receiptPrinter : settings.sheetPrinter;
                paper = receipt ? settings.receiptPaper : "a4";
                cut = settings.cut;
            }
            if (string.IsNullOrEmpty(printer)) throw new AgentException(receipt ? "no_receipt_printer" : "no_sheet_printer");
            if (!Names().Contains(printer)) throw new AgentException("printer_missing");

            lock (PrintLock)
            {
                step = "layout";
                string job = Path.Combine(Home, "jobs", Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(job);
                try
                {
                    if (paper == "a4")
                    {
                        string extra = receipt ? "@page{size:A4;margin:12mm!important}html,body{width:auto!important}main{max-width:90mm!important}" : "";
                        var pages = Pages(job, html, extra, 2480); // A4 at 300 dpi
                        if (pages == null) throw new AgentException("no_pdf"); // nothing was printed: the website opens the browser's window
                        try { step = "print"; PrintSheets(printer, pages); }
                        finally { pages.ForEach(p => p.Dispose()); }
                    }
                    else
                    {
                        int mm = paper == "58" ? 48 : 72, dots = mm * 8; // what the print head covers, 8 dots per mm
                        // Black only: greys on a thermal head come out as dust.
                        string extra = "@page{size:" + mm + "mm 1000mm;margin:0!important}html,body{width:" + mm + "mm!important;margin:0!important}body{padding:0 1mm!important;box-sizing:border-box}"
                            + "*{color:#000!important;border-color:#000!important;background-color:transparent!important}";
                        var pages = Pages(job, html, extra, dots) ?? new List<Bitmap> { Picture(job, html, extra, dots) };
                        try { step = "print"; PrintRoll(printer, pages, cut); }
                        finally { pages.ForEach(p => p.Dispose()); }
                    }
                }
                finally { Remove(job); }
            }
            return new Dictionary<string, object> { { "ok", true }, { "printer", printer }, { "offline", OfflinePrinters().Contains(printer) } };
        }

        static void Remove(string dir)
        {
            for (int i = 0; i < 20; i++)
            {
                try { if (Directory.Exists(dir)) Directory.Delete(dir, true); return; }
                catch (IOException) { Thread.Sleep(100); }
                catch (UnauthorizedAccessException) { Thread.Sleep(100); }
            }
        }

        /// <summary>Whatever a power cut left behind.</summary>
        static void Clean() { Remove(Path.Combine(Home, "jobs")); }

        /// <summary>The paper's pages as pictures, or null when this Windows cannot read PDF.</summary>
        static List<Bitmap> Pages(string job, string html, string extraCss, int width)
        {
            if (noPdf) return null;
            string pdf = Layout(job, html, extraCss);
            try { return PdfPages.Render(pdf, width); }
            catch (TypeLoadException) { noPdf = true; return null; } // the Windows component is not there
        }

        /// <summary>A roll paper drawn by the browser itself, for a Windows without a PDF reader: one picture, up to a metre long.</summary>
        static Bitmap Picture(string job, string html, string extraCss, int dots)
        {
            step = "picture";
            // A picture is taken of the screen: the paper's printing styles are made to hold there too.
            string printed = Regex.Replace(html, @"@media\s+print\b", "@media all");
            string png = Path.Combine(job, "p.png");
            // 8 dots per mm = 203.2 dpi. The window is wider than the paper (browsers have a smallest width) and cut to size here.
            Browse(job, printed, extraCss + "html,body{background:#fff!important}", "--hide-scrollbars --force-device-scale-factor=2.1166667 --window-size=800,3800 --screenshot=\"" + png + "\"", png);
            using (var shot = new Bitmap(png))
            {
                var page = new Bitmap(dots, shot.Height, PixelFormat.Format32bppArgb);
                using (var g = Graphics.FromImage(page))
                {
                    g.Clear(Color.White);
                    g.DrawImage(shot, new Rectangle(0, 0, shot.Width, shot.Height), 0, 0, shot.Width, shot.Height, GraphicsUnit.Pixel);
                }
                int stride = (dots + 7) / 8;
                byte[] rows = Threshold(page, stride);
                // Ink on the last line: the paper is longer than the picture. Never print a receipt cut short.
                for (int i = rows.Length - stride; i < rows.Length; i++)
                    if (rows[i] != 0) { page.Dispose(); throw new AgentException("too_big"); }
                return page;
            }
        }

        public static void Step(string name) { step = name; }

        static string FindBrowser()
        {
            foreach (string exe in new[] { "msedge.exe", "chrome.exe" })
                foreach (var root in new[] { Registry.LocalMachine, Registry.CurrentUser })
                    using (var k = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                    {
                        string p = k == null ? null : k.GetValue(null) as string;
                        if (p != null && File.Exists(p = p.Trim('"'))) return p;
                    }
            throw new AgentException("no_browser");
        }

        /// <summary>HTML -> PDF with Edge, without scripts and without any network access.</summary>
        static string Layout(string job, string html, string extraCss)
        {
            string pdf = Path.Combine(job, "p.pdf");
            Browse(job, html, extraCss, "--no-pdf-header-footer --print-to-pdf=\"" + pdf + "\"", pdf);
            return pdf;
        }

        /// <summary>Opens the paper in a hidden browser that writes `result`.</summary>
        static void Browse(string job, string html, string extraCss, string what, string result)
        {
            string page = Path.Combine(job, "p.html");
            // The policy comes first: it holds for everything after it.
            string doc = "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'\">"
                + html + (extraCss == "" ? "" : "<style>" + extraCss + "</style>");
            File.WriteAllText(page, doc, new UTF8Encoding(false));
            string args = "--headless=new --disable-gpu --no-first-run --no-default-browser-check --disable-extensions --disable-sync --disable-background-networking"
                + " --disable-component-update " + what
                + " --user-data-dir=\"" + Path.Combine(Home, "browser") + "\" \"" + new Uri(page).AbsoluteUri + "\"";
            using (var p = Process.Start(new ProcessStartInfo(FindBrowser(), args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Home }))
            {
                if (!p.WaitForExit(40000))
                {
                    try { p.Kill(); } catch (InvalidOperationException) { } catch (Win32Exception) { }
                    throw new AgentException("layout", "layout timeout");
                }
                if (!File.Exists(result) || new FileInfo(result).Length == 0) throw new AgentException("layout", "layout exit " + p.ExitCode);
            }
        }

        static void PrintSheets(string printer, List<Bitmap> pages)
        {
            if (DryRun != null) { Dump(pages, "sheet"); return; }
            using (var doc = new PrintDocument())
            {
                doc.DocumentName = "ITop Med"; // never a patient's name: the queue is visible to everyone
                doc.PrinterSettings.PrinterName = printer;
                if (!doc.PrinterSettings.IsValid) throw new AgentException("printer_missing");
                doc.PrintController = new StandardPrintController(); // no "printing" window
                foreach (PaperSize s in doc.PrinterSettings.PaperSizes)
                    if (s.Kind == PaperKind.A4) { doc.DefaultPageSettings.PaperSize = s; break; }
                doc.DefaultPageSettings.Landscape = false;
                int at = 0;
                doc.PrintPage += (s, e) =>
                {
                    // The paper has its own margins: the picture covers the whole sheet, edge to edge.
                    e.Graphics.DrawImage(pages[at], -e.PageSettings.HardMarginX, -e.PageSettings.HardMarginY, 827f, 827f * pages[at].Height / pages[at].Width);
                    e.HasMorePages = ++at < pages.Count;
                };
                doc.Print();
            }
        }

        static void Dump(List<Bitmap> pages, string name)
        {
            for (int i = 0; i < pages.Count; i++) pages[i].Save(Path.Combine(DryRun, name + "-" + DateTime.Now.ToString("HHmmssfff") + "-" + (i + 1) + ".png"), ImageFormat.Png);
        }

        static void PrintRoll(string printer, List<Bitmap> pages, bool cut)
        {
            var job = new MemoryStream();
            Put(job, 0x1B, 0x40); // start clean
            foreach (Bitmap page in pages)
            {
                int width = page.Width, stride = (width + 7) / 8, last = -1;
                byte[] rows = Threshold(page, stride);
                for (int i = rows.Length - 1; i >= 0; i--) if (rows[i] != 0) { last = i / stride; break; }
                int height = last + 1; // the rest of the page is empty: no paper is wasted on it
                if (DryRun != null && height > 0)
                    using (var b = FromRows(rows, stride, width, height)) Dump(new List<Bitmap> { b }, "roll");
                // In slices: cheap printers have a small memory.
                for (int y = 0; y < height; y += 128)
                {
                    int h = Math.Min(128, height - y);
                    Put(job, 0x1D, 0x76, 0x30, 0, (byte)stride, (byte)(stride >> 8), (byte)h, (byte)(h >> 8));
                    job.Write(rows, y * stride, h * stride);
                }
            }
            if (cut) Put(job, 0x1B, 0x64, 2, 0x1D, 0x56, 66, 0); // feed to the knife, cut
            else Put(job, 0x1B, 0x64, 5); // far enough to tear off
            if (DryRun != null) File.WriteAllBytes(Path.Combine(DryRun, "roll-last.bin"), job.ToArray());
            else RawPrinter.Send(printer, job.ToArray());
        }

        static void Put(Stream s, params byte[] b) { s.Write(b, 0, b.Length); }

        /// <summary>The picture as printer dots, one bit each (1 = black).</summary>
        static byte[] Threshold(Bitmap page, int stride)
        {
            var rows = new byte[stride * page.Height];
            var data = page.LockBits(new Rectangle(0, 0, page.Width, page.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                var line = new byte[data.Stride];
                for (int y = 0; y < page.Height; y++)
                {
                    Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), line, 0, line.Length);
                    for (int x = 0; x < page.Width; x++)
                    {
                        int i = x * 4, light = (line[i] * 29 + line[i + 1] * 150 + line[i + 2] * 77) >> 8;
                        if (light < 170 && line[i + 3] > 127) rows[y * stride + (x >> 3)] |= (byte)(0x80 >> (x & 7));
                    }
                }
            }
            finally { page.UnlockBits(data); }
            return rows;
        }

        static Bitmap FromRows(byte[] rows, int stride, int width, int height)
        {
            var b = new Bitmap(width, height);
            for (int y = 0; y < height; y++)
                for (int x = 0; x < width; x++)
                    b.SetPixel(x, y, (rows[y * stride + (x >> 3)] & (0x80 >> (x & 7))) != 0 ? Color.Black : Color.White);
            return b;
        }
    }

    /// <summary>PDF pages as pictures, with the PDF reader that is part of Windows 10 and 11.</summary>
    static class PdfPages
    {
        public static List<Bitmap> Render(string file, int width)
        {
            Program.Step("render");
            var pages = new List<Bitmap>();
            var pdf = Done(Windows.Data.Pdf.PdfDocument.LoadFromFileAsync(Done(Windows.Storage.StorageFile.GetFileFromPathAsync(file))));
            for (uint i = 0; i < pdf.PageCount; i++)
                using (var page = pdf.GetPage(i))
                using (var target = new Windows.Storage.Streams.InMemoryRandomAccessStream())
                {
                    var drawing = page.RenderToStreamAsync(target, new Windows.Data.Pdf.PdfPageRenderOptions { DestinationWidth = (uint)width });
                    while (drawing.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(5);
                    drawing.GetResults();
                    var png = new byte[target.Size];
                    using (var reader = new Windows.Storage.Streams.DataReader(target.GetInputStreamAt(0)))
                    {
                        var load = reader.LoadAsync((uint)png.Length);
                        while (load.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(5);
                        load.GetResults();
                        reader.ReadBytes(png);
                    }
                    using (var memory = new MemoryStream(png))
                    using (var b = new Bitmap(memory)) pages.Add(new Bitmap(b));
                }
            return pages;
        }

        static T Done<T>(Windows.Foundation.IAsyncOperation<T> op)
        {
            while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(5);
            return op.GetResults();
        }
    }

    /// <summary>Printer commands straight to the printer, past the driver's own drawing.</summary>
    static class RawPrinter
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct DocInfo { public string Name; public string Output; public string Type; }

        [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinterW(string name, out IntPtr printer, IntPtr defaults);
        [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr printer);
        [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern int StartDocPrinterW(IntPtr printer, int level, ref DocInfo info);
        [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr printer);
        [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr printer);
        [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr printer);
        [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr printer, byte[] data, int count, out int written);

        public static void Send(string name, byte[] data)
        {
            IntPtr printer;
            if (!OpenPrinterW(name, out printer, IntPtr.Zero)) throw new AgentException("printer_missing", "open " + Marshal.GetLastWin32Error());
            try
            {
                var info = new DocInfo { Name = "ITop Med", Type = "RAW" };
                if (StartDocPrinterW(printer, 1, ref info) == 0)
                {
                    int raw = Marshal.GetLastWin32Error();
                    info.Type = "XPS_PASS"; // what newer ("v4") drivers call the same thing
                    if (StartDocPrinterW(printer, 1, ref info) == 0) throw new AgentException("failed", "start " + raw + "/" + Marshal.GetLastWin32Error());
                }
                bool ok = StartPagePrinter(printer);
                int error = ok ? 0 : Marshal.GetLastWin32Error();
                for (int at = 0, n; ok && at < data.Length; at += n)
                {
                    var part = new byte[Math.Min(32768, data.Length - at)];
                    Buffer.BlockCopy(data, at, part, 0, part.Length);
                    ok = WritePrinter(printer, part, part.Length, out n) && n > 0;
                    if (!ok) error = Marshal.GetLastWin32Error();
                }
                EndPagePrinter(printer);
                EndDocPrinter(printer);
                if (!ok) throw new AgentException("failed", "write " + error);
            }
            finally { ClosePrinter(printer); }
        }
    }
}
