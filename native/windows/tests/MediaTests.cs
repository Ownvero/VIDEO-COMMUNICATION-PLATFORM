using System;
using System.IO;
using System.Linq;
using Ownvero;

static void Check(bool value, string reason)
{
    if (!value) throw new Exception(reason);
}

foreach (int fps in new[] { 30, 60 })
foreach (int cap in new[] { 720, 1080, 2160 })
{
    var profile = new Profile(7680, 4320, cap, fps);
    Check(profile.Width == cap * 16 / 9 && profile.Height == cap, "cap");
    Check(!profile.BelowTarget(99 * fps, TimeSpan.FromSeconds(100)), "target boundary");
    Check(profile.BelowTarget(99 * fps - 1, TimeSpan.FromSeconds(100)), "frame loss");
    try { profile.RequireSpace(512 * 1024 * 1024); throw new Exception("disk reserve"); }
    catch (IOException) { }
    profile.RequireSpace(600 * 1024 * 1024);
}
Check(new Profile(849, 1201, 1080, 60).Width == 848, "no upscaling, round even");
Check(new Profile(1080, 1920, 720, 30).Height == 1280, "portrait");
Console.WriteLine("PASS  30/60 fps bounds, 720p–UHD, portrait, disk reserve and cadence warning");

string folder = args.Single();
foreach (string name in new[] { "av", "silent" })
{
    var original = File.ReadAllBytes(Path.Combine(folder, name + ".mp4"));
    var movie = FragmentedMovie.Inspect(new MemoryStream(original));
    Check(movie.Complete && movie.Frames == 120 && movie.AudioSamples > 0 == (name == "av"), "sample counts");
    Check(Math.Abs(movie.VideoSeconds - 4) < 0.04 && !movie.UnequalLengths, "sample durations");
    if (name == "av") Check(Math.Abs(movie.AudioSeconds - 4) < 0.04, "audio durations");
    string source = Path.Combine(folder, name + ".recording.mp4");
    string destination = Path.Combine(folder, name + ".recovered.mp4");
    byte[] interrupted = original.Take((int)movie.LastFragment - 1).ToArray();
    byte[] shortened = interrupted.ToArray();
    int body = System.Text.Encoding.ASCII.GetString(shortened).LastIndexOf("mdat", StringComparison.Ordinal);
    var size = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(shortened.AsSpan(body - 4));
    System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(shortened.AsSpan(body - 4), size - 1);
    var invalid = FragmentedMovie.Inspect(new MemoryStream(shortened));
    Check(!invalid.Complete && invalid.Frames == 90, "sample bytes exceed declared mdat");
    File.WriteAllBytes(source, interrupted);
    var salvaged = FragmentedMovie.Recover(source, destination);
    Check(!salvaged.Complete && salvaged.Frames == 90, "partial mdat");
    byte[] recovered = File.ReadAllBytes(destination);
    Check(original.Take(recovered.Length).SequenceEqual(recovered), "prefix bytes");
    Check(File.ReadAllBytes(source).SequenceEqual(interrupted), "preserve source");
    try { FragmentedMovie.Recover(source, destination); throw new Exception("overwrite"); }
    catch (IOException) { }
    Check(File.ReadAllBytes(destination).SequenceEqual(recovered), "preserve prior recovery");
    Check(!Directory.GetFiles(folder, "*.tmp").Any(), "staging cleanup");
    foreach (var bad in new[] { new byte[0], new byte[8], original.Take(300).ToArray(),
        new byte[] {0,0,0,1,109,100,97,116,255,255,255,255,255,255,255,255} })
        Check(!FragmentedMovie.Inspect(new MemoryStream(bad)).Complete, "bad header");
    Console.WriteLine($"PASS  {name} complete {movie.Frames}, recovered {salvaged.Frames}, originals preserved");
}

var signal = new AudioMonitor("Mic", "input");
signal.Inspect("system", 1, 5);
signal.Inspect("input", 0.0001, 10);
Check(signal.Warning(11, true) != "", "wrong source and silence");
signal.Inspect("input", 0.08, int.MaxValue - 1);
Check(signal.Warning(int.MinValue, false) == "", "peak over tick rollover");
Check(signal.Warning(int.MinValue + 5000, false) != "", "quiet device");
Check(signal.Warning(int.MinValue + 5000, true) == "", "audio observed");
Console.WriteLine("PASS  independent source silence warnings and clock rollover");
