using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using ScreenRecorderLib;

namespace Ownvero;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Ownvero", "Recordings");
            Directory.CreateDirectory(folder);
            // Hold an exclusive handle across capture and recovery, including other desktop sessions.
            using var owner = File.Open(Path.Combine(folder, ".active"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            Application.Run(new RecorderWindow(folder));
        }
        catch (Exception error)
        {
            MessageBox.Show("Could not start Ownvero. Close other instances and check folder access, the x64 Visual C++ runtime and Media Foundation.\n\n" + error.Message,
                "Ownvero", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}

internal sealed class RecorderWindow : Form
{
    private sealed class Choice(string name, object device)
    {
        internal readonly object Device = device;
        public override string ToString() => name;
    }

    private readonly string folder;
    private readonly DriveInfo volume;
    private readonly ComboBox source = Selector(), camera = Selector(), mic = Selector(), sound = Selector();
    private readonly ComboBox quality = Selector(), speed = Selector();
    private readonly CheckBox hardware = new() { Text = "Prefer &hardware encoding", AutoSize = true, Checked = true };
    private readonly CheckBox pointer = new() { Text = "Show &pointer", AutoSize = true, Checked = true };
    private readonly Label status = new() { AutoSize = true, Padding = new Padding(0, 8, 0, 8) };
    private readonly TableLayoutPanel setup = Panel(2);
    private readonly Button start = ActionButton("&Record"), stop = ActionButton("&Stop and save"), pause = ActionButton("&Pause");
    private readonly Button recover = ActionButton("Reco&ver"), show = ActionButton("Open &folder");
    private readonly Timer monitor = new() { Interval = 500 };
    private readonly Stopwatch active = new(), stalled = new();
    private Recorder recorder;
    private RecordingSourceBase currentSource;
    private readonly List<AudioMonitor> audio = new();
    private Profile profile;
    private bool finishing, copying;
    private string pending, stopReason;
    private int frames;
    private string[] interrupted = Array.Empty<string>();

    private static ComboBox Selector() => new()
    {
        DropDownStyle = ComboBoxStyle.DropDownList, Width = 305, Margin = new Padding(3, 5, 3, 5)
    };

    private static Button ActionButton(string name) => new()
    {
        AutoSize = true, Text = name, Padding = new Padding(8, 4, 8, 4), UseVisualStyleBackColor = true
    };

    private static TableLayoutPanel Panel(int columns) => new()
    {
        AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = columns
    };

    private void Field(string text, ComboBox input)
    {
        setup.Controls.Add(new Label { AutoSize = true, Text = text, Anchor = AnchorStyles.Left });
        input.AccessibleName = text;
        setup.Controls.Add(input);
    }

    internal RecorderWindow(string root)
    {
        folder = root;
        volume = new DriveInfo(Path.GetPathRoot(root));
        Text = "Ownvero";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Segoe UI", 10);
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        StartPosition = FormStartPosition.CenterScreen;
        var main = Panel(1);
        main.Padding = new Padding(14);
        var heading = new Label { AutoSize = true, Text = "New recording", Font = new Font(Font, FontStyle.Bold) };
        var refresh = ActionButton("Refresh &devices");
        heading.Anchor = AnchorStyles.Left;
        refresh.Anchor = AnchorStyles.Right;
        setup.Controls.Add(heading);
        setup.Controls.Add(refresh);
        Field("Source", source);
        Field("Camera overlay", camera);
        Field("Microphone", mic);
        Field("All app audio", sound);
        Field("Maximum size", quality);
        Field("Target rate", speed);
        setup.Controls.Add(pointer);
        setup.Controls.Add(hardware);
        main.Controls.Add(setup);
        main.Controls.Add(status);
        var actions = Panel(5);
        actions.Controls.AddRange(new Control[] { start, pause, stop, show, recover });
        main.Controls.Add(actions);
        Controls.Add(main);
        quality.Items.AddRange(new[] { "720p", "1080p", "4K UHD" });
        quality.SelectedIndex = 1;
        speed.Items.AddRange(new[] { "30 fps", "60 fps" });
        speed.SelectedIndex = 0;
        status.Text = "Saved locally. Ask for consent before recording.";
        source.SelectedIndexChanged += (_, _) =>
        {
            camera.Enabled = pointer.Enabled = Selected(source) is not VideoCaptureRecordingSource;
            start.Enabled = Selected(source) != null;
        };
        refresh.Click += (_, _) => Devices();
        show.Click += (_, _) => OpenFolder();
        start.Click += (_, _) => Begin();
        pause.Click += (_, _) =>
        {
            if (recorder?.Status == RecorderStatus.Paused) recorder.Resume();
            else if (recorder?.Status == RecorderStatus.Recording) recorder.Pause();
        };
        stop.Click += (_, _) => Stop();
        recover.Click += async (_, _) => await Recover();
        monitor.Tick += (_, _) => Tick();
        Shown += (_, _) =>
        {
            Devices();
            Scan();
            Toggle(false);
        };
        FormClosing += (_, e) =>
        {
            if (recorder == null && !copying) return;
            e.Cancel = true;
            if (!finishing && !copying) Stop();
        };
        FormClosed += (_, _) => monitor.Dispose();
    }

    private static object Selected(ComboBox box) => (box.SelectedItem as Choice)?.Device;

    private void Devices()
    {
        start.Enabled = false;
        foreach (var box in new[] { source, camera, mic, sound })
        {
            box.Items.Clear();
            box.Items.Add(box == source ? "Choose a display, window or camera" : "Off");
            box.SelectedIndex = 0;
        }
        try
        {
            // Start and release Media Foundation for camera enumeration without opening any source.
            using var enumeration = Recorder.CreateRecorder(RecorderOptions.Default);
            foreach (var screen in Recorder.GetDisplays())
                source.Items.Add(new Choice($"Display  ·  {screen.FriendlyName}  {screen.DeviceName}", screen));
            int own = Process.GetCurrentProcess().Id;
            foreach (var window in Recorder.GetWindows().Where(w => w.Pid.HasValue && w.Pid != own))
                source.Items.Add(new Choice("Window  ·  " + window.Title, window));
            foreach (var device in Recorder.GetSystemVideoCaptureDevices())
            {
                source.Items.Add(new Choice("Camera  ·  " + device.FriendlyName, device));
                camera.Items.Add(new Choice(device.FriendlyName, device));
            }
            foreach (var device in Recorder.GetSystemAudioCaptureDevices())
                mic.Items.Add(new Choice(device.FriendlyName, device));
            foreach (var device in Recorder.GetSystemAudioLoopbackDevices())
                sound.Items.Add(new Choice(device.FriendlyName, device));
        }
        catch (Exception error) { Warn(error.Message); }
    }

    private void OpenFolder()
    {
        try { Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true }); }
        catch (Exception error) { Warn(error.Message); }
    }

    private void Warn(string message) =>
        MessageBox.Show(this, message, "Ownvero", MessageBoxButtons.OK, MessageBoxIcon.Warning);

    private void Toggle(bool recording)
    {
        SuspendLayout();
        setup.Visible = start.Visible = show.Visible = !recording;
        pause.Visible = stop.Visible = TopMost = recording;
        recover.Visible = !recording && interrupted.Length > 0;
        pause.Text = "&Pause";
        pause.Enabled = false;
        stop.Enabled = recording;
        ResumeLayout(true);
        // Keep the expanded controls reachable after moving the floating panel.
        var area = Screen.FromControl(this).WorkingArea;
        Location = new Point(Math.Max(area.Left, Math.Min(Left, area.Right - Width)),
            Math.Max(area.Top, Math.Min(Top, area.Bottom - Height)));
    }

    private RecorderOptions Configure()
    {
        var options = RecorderOptions.Default;
        var cursor = pointer.Checked;
        var choice = Selected(source);
        RecordingSourceBase video = choice switch
        {
            RecordableWindow window when Recorder.GetWindows().Any(w => w.Handle == window.Handle &&
                w.Pid == window.Pid && w.Title == window.Title) =>
                new WindowRecordingSource(window.Handle) { IsCursorCaptureEnabled = cursor, IsBorderRequired = true },
            RecordableDisplay screen when Recorder.GetDisplays().Any(d => d.DeviceName == screen.DeviceName &&
                d.FriendlyName == screen.FriendlyName) =>
                new DisplayRecordingSource(screen.DeviceName) { RecorderApi = RecorderApi.WindowsGraphicsCapture,
                    IsCursorCaptureEnabled = cursor, IsBorderRequired = true },
            RecordableCamera cam => new VideoCaptureRecordingSource(cam.DeviceName),
            _ => throw new InvalidOperationException("The selected source changed. Refresh devices and select it again.")
        };
        currentSource = video;
        options.SourceOptions.RecordingSources.Add(video);
        options.MouseOptions.IsMousePointerEnabled = cursor;
        var size = Recorder.GetOutputDimensionsForRecordingSources(options.SourceOptions.RecordingSources);
        if (size.OutputCoordinates.Count != 1) throw new InvalidOperationException("This source is unavailable.");
        var dimensions = size.CombinedOutputSize;
        profile = new Profile(dimensions.Width, dimensions.Height, new[] { 720, 1080, 2160 }[quality.SelectedIndex],
            speed.SelectedIndex == 0 ? 30 : 60);
        profile.RequireSpace(volume.AvailableFreeSpace);
        options.OutputOptions.OutputFrameSize = new ScreenSize(profile.Width, profile.Height);
        options.VideoEncoderOptions = new VideoEncoderOptions
        {
            Encoder = new H264VideoEncoder { BitrateMode = H264BitrateControlMode.CBR },
            Framerate = profile.FramesPerSecond, Bitrate = profile.Bitrate, IsFixedFramerate = true,
            IsHardwareEncodingEnabled = hardware.Checked, IsFragmentedMp4Enabled = true, IsMp4FastStartEnabled = false
        };
        if (camera.Enabled && Selected(camera) is RecordableCamera overlay)
        {
            options.OverlayOptions.Overlays.Add(new VideoCaptureOverlay(overlay.DeviceName)
            {
                AnchorPoint = ScreenRecorderLib.Anchor.BottomRight, Offset = new ScreenSize(12, 12),
                Size = new ScreenSize(dimensions.Width / 4, dimensions.Height / 4), Stretch = StretchMode.Uniform
            });
        }
        audio.Clear();
        void AddAudio(string label, AudioSourceBase device)
        {
            options.AudioOptions.AudioSources.Add(device);
            audio.Add(new AudioMonitor(label, device.ID));
        }
        if (Selected(mic) is RecordableAudioCaptureDevice input)
            AddAudio("Mic", new CaptureAudioSource(input.DeviceName));
        if (Selected(sound) is RecordableAudioLoopbackDevice output)
            AddAudio("App audio", new LoopbackAudioSource(output.DeviceName));
        options.AudioOptions.IsAudioEnabled = audio.Count > 0;
        options.AudioOptions.Bitrate = AudioBitrate.bitrate_160kbps;
        return options;
    }

    private void Begin()
    {
        if (recorder != null || copying) return;
        try
        {
            var options = Configure();
            pending = Path.Combine(folder, $"Ownvero-{DateTime.Now:yyyyMMdd-HHmmss}-{Guid.NewGuid():N}.recording.mp4");
            var engine = Recorder.CreateRecorder(options);
            recorder = engine;
            // The callbacks run on Media Foundation threads. Ignore late events from an earlier take.
            void Dispatch(Action action) => BeginInvoke(new Action(() => { if (recorder == engine) action(); }));
            if (audio.Count > 0)
            {
                engine.OnAudioPacketRecorded += (_, args) =>
                {
                    if (engine.Status != RecorderStatus.Recording || args.AudioData == null) return;
                    foreach (var packet in args.AudioData.Sources)
                    foreach (var meter in audio)
                        meter.Inspect(packet.Id, packet.Gain, Environment.TickCount);
                };
            }
            engine.OnRecordingFailed += (_, args) => Dispatch(() => Finish(args.Error ?? "Recording failed."));
            engine.OnRecordingComplete += (_, _) => Dispatch(() => Finish(null));
            engine.OnStatusChanged += (_, args) => Dispatch(() =>
            {
                if (finishing) return;
                if (args.Status == RecorderStatus.Recording)
                {
                    active.Start();
                    stalled.Restart();
                    pause.Text = "&Pause";
                    pause.Enabled = true;
                }
                else if (args.Status == RecorderStatus.Paused)
                {
                    active.Stop();
                    pause.Text = "&Resume";
                    status.Text = $"Paused  ·  {active.Elapsed:hh\\:mm\\:ss}  ·  Devices still active";
                }
            });
            active.Reset();
            stalled.Restart();
            frames = 0;
            finishing = false;
            stopReason = null;
            status.Text = "Starting…";
            Toggle(true);
            if (!Recorder.SetExcludeFromCapture(Handle, true) && Selected(source) is RecordableDisplay)
                WindowState = FormWindowState.Minimized;
            monitor.Start();
            engine.Record(pending);
        }
        catch (Exception error)
        {
            if (recorder == null)
            {
                currentSource?.Dispose();
                currentSource = null;
                Warn(error.Message);
            }
            else Finish(error.Message);
        }
    }

    private void Tick()
    {
        if (recorder == null || finishing) return;
        try
        {
            profile.RequireSpace(volume.AvailableFreeSpace);
            if (recorder.Status == RecorderStatus.Paused) return;
            if (frames != recorder.CurrentFrameNumber)
            {
                frames = recorder.CurrentFrameNumber;
                stalled.Restart();
            }
            if (stalled.Elapsed.TotalSeconds > 15)
            {
                Stop("The encoder stalled. Check the saved recording.");
                return;
            }
            if (!active.IsRunning) return;
            string warning = profile.BelowTarget(frames, active.Elapsed) ? "  ·  Below target" : "";
            if (audio.Count > 0 && active.Elapsed.TotalSeconds > 5)
                warning += string.Concat(audio.Select(meter => meter.Warning(Environment.TickCount, false)));
            status.Text = $"Recording  ·  {active.Elapsed:hh\\:mm\\:ss}  ·  {frames / Math.Max(1, active.Elapsed.TotalSeconds):0.0} fps{warning}";
        }
        catch (Exception error) { Stop(error.Message); }
    }

    private void Stop(string reason = null)
    {
        if (recorder == null || finishing) return;
        stopReason = reason;
        finishing = true;
        stop.Enabled = pause.Enabled = false;
        status.Text = "Saving…";
        active.Stop();
        monitor.Stop();
        recorder.Stop();
    }

    private void Finish(string error)
    {
        active.Stop();
        monitor.Stop();
        var engine = recorder;
        recorder = null;
        try
        {
            engine.Dispose();
            currentSource?.Dispose();
            currentSource = null;
            if (error != null)
                throw new IOException(error + (hardware.Checked ? "\nTry turning off hardware encoding or lowering the frame rate." : ""));
            FragmentedMovie movie;
            using (var stream = File.OpenRead(pending)) movie = FragmentedMovie.Inspect(stream);
            if (!movie.Complete || (audio.Count > 0 && movie.AudioSamples == 0))
                throw new InvalidDataException("The recording is incomplete or missing a requested track.");
            File.Move(pending, Rename(pending, ".mp4"));
            var warning = profile.BelowTarget(movie.Frames, active.Elapsed) ? "  ·  Below target rate" : "";
            warning += string.Concat(audio.Select(meter => meter.Warning(Environment.TickCount, true)));
            if (movie.UnequalLengths) warning += "  ·  Check audio timing";
            if (!finishing) stopReason = "The source stopped unexpectedly. Check the end before sharing.";
            status.Text = $"Saved  ·  {profile.Width} × {profile.Height}  ·  {movie.Frames:N0} frames{warning}";
        }
        catch (Exception problem)
        {
            status.Text = "Check unfinished files in the recording folder.";
            stopReason = problem.Message + "\nAny saved fragments were kept.";
        }
        Recorder.SetExcludeFromCapture(Handle, false);
        WindowState = FormWindowState.Normal;
        Scan();
        Toggle(false);
        if (stopReason != null) Warn(stopReason);
    }

    private static string Rename(string original, string suffix) =>
        original.Substring(0, original.Length - ".recording.mp4".Length) + suffix;
    private static string RecoveryPath(string original) => Rename(original, ".recovered.mp4");

    private void Scan()
    {
        try
        {
            interrupted = Directory.GetFiles(folder, "Ownvero-*.recording.mp4")
                .Where(file => file.EndsWith(".recording.mp4", StringComparison.OrdinalIgnoreCase)
                    && !File.Exists(RecoveryPath(file)) && !File.GetAttributes(file).HasFlag(FileAttributes.ReparsePoint))
                .OrderByDescending(file => file).ToArray();
            if (interrupted.Length > 0) status.Text = $"Found {interrupted.Length} unfinished recording(s). Recover a copy.";
        }
        catch (Exception error) { Warn(error.Message); }
    }

    private async Task Recover()
    {
        copying = true;
        Enabled = false;
        try
        {
            foreach (var file in interrupted)
            {
                var answer = MessageBox.Show(this, $"Recover complete fragments from {Path.GetFileName(file)}?\nThe original will stay in place. The end may be missing.",
                    "Ownvero", MessageBoxButtons.YesNoCancel);
                if (answer == DialogResult.Cancel) break;
                if (answer != DialogResult.Yes) continue;
                status.Text = "Copying complete fragments…";
                try
                {
                    var movie = await Task.Run(() => FragmentedMovie.Recover(file, RecoveryPath(file)));
                    status.Text = $"Recovered {movie.Frames:N0} frames. Review the copy before sharing.";
                }
                catch (Exception error) { Warn(error.Message); }
            }
        }
        finally
        {
            copying = false;
            Enabled = true;
            Scan();
            Toggle(false);
        }
    }
}
