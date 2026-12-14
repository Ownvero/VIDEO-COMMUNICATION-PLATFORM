using System;
using System.IO;

namespace Ownvero;

internal readonly struct Profile
{
    internal readonly int Width, Height, FramesPerSecond, Bitrate;

    internal Profile(double width, double height, int cap, int fps)
    {
        if (!(width >= 16 && height >= 16 && width <= 65536 && height <= 65536))
            throw new InvalidOperationException("Choose another source. This one is unavailable or too small.");
        if (cap is not (720 or 1080 or 2160) || fps is not (30 or 60))
            throw new ArgumentOutOfRangeException();
        double scale = Math.Min(1, Math.Min(cap / Math.Min(width, height), cap * 16.0 / 9 / Math.Max(width, height)));
        Width = (int)(width * scale / 2) * 2;
        Height = (int)(height * scale / 2) * 2;
        if (Width < 16 || Height < 16) throw new InvalidOperationException("Choose a wider source.");
        FramesPerSecond = fps;
        Bitrate = Math.Max(1_000_000, (int)(Width * Height * (fps == 60 ? 7.5 : 5)));
    }

    internal bool BelowTarget(long count, TimeSpan active) =>
        active.TotalSeconds >= 3 && count < FramesPerSecond * active.TotalSeconds * 0.99;

    internal void RequireSpace(long free)
    {
        if (free < 512L * 1024 * 1024 + Bitrate / 8L * 5)
            throw new IOException("Low disk space. Free at least 600 MB before recording.");
    }
}
