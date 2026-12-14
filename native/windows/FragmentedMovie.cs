using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace Ownvero;

// Inspect just ISO BMFF headers. Skip encoded payloads by seeking, even on multi-GiB takes.
// This is a structural test, not a decoder. Recovery never rewrites the only copy.
internal sealed class FragmentedMovie
{
    private readonly struct Box
    {
        internal readonly string Type;
        internal readonly long Body, End;
        internal Box(string type, long body, long end) => (Type, Body, End) = (type, body, end);
    }

    internal long Frames { get; private set; }
    internal long AudioSamples { get; private set; }
    internal double VideoSeconds { get; private set; }
    internal double AudioSeconds { get; private set; }
    internal bool UnequalLengths => AudioSamples > 0 && Math.Abs(VideoSeconds - AudioSeconds) > 0.05;
    internal long LastFragment { get; private set; }
    internal bool Complete { get; private set; }

    private static uint Read32(Stream stream)
    {
        int a = stream.ReadByte(), b = stream.ReadByte(), c = stream.ReadByte(), d = stream.ReadByte();
        if (d < 0) throw new EndOfStreamException();
        return (uint)((a << 24) | (b << 16) | (c << 8) | d);
    }

    private static uint Field(Stream stream, Box box, int offset)
    {
        if (box.End - box.Body < offset + 4) throw new InvalidDataException();
        stream.Position = box.Body + offset;
        return Read32(stream);
    }

    private static string FourCC(uint code) =>
        Encoding.ASCII.GetString(new[] { (byte)(code >> 24), (byte)(code >> 16), (byte)(code >> 8), (byte)code });

    private static IEnumerable<Box> Children(Stream stream, Box parent)
    {
        long at = parent.Body;
        while (at < parent.End)
        {
            stream.Position = at;
            long remaining = parent.End - at;
            if (remaining < 8) throw new InvalidDataException();
            long size = Read32(stream);
            string type = FourCC(Read32(stream));
            if (size == 1)
            {
                if (remaining < 16) throw new InvalidDataException();
                size = ((long)Read32(stream) << 32) | Read32(stream);
            }
            // A box extending to EOF cannot prove a completed write after a crash.
            if (size < stream.Position - at || size > remaining) throw new InvalidDataException();
            at += size;
            yield return new Box(type, stream.Position, at);
        }
    }

    private static Box Find(Stream stream, Box box, string type)
    {
        foreach (var child in Children(stream, box))
            if (child.Type == type) return child;
        throw new InvalidDataException("Missing MP4 " + type);
    }

    private sealed class Track(string kind, uint scale)
    {
        internal readonly string Kind = kind;
        internal readonly uint Scale = scale;
        internal uint Size, Duration;
    }

    private static Dictionary<uint, Track> Tracks(Stream stream, Box movie)
    {
        var tracks = new Dictionary<uint, Track>();
        foreach (var track in Children(stream, movie).Where(b => b.Type == "trak"))
        {
            var header = Find(stream, track, "tkhd");
            uint version = Field(stream, header, 0) >> 24;
            uint id = Field(stream, header, version == 1 ? 20 : 12);
            var media = Find(stream, track, "mdia");
            var mdhd = Find(stream, media, "mdhd");
            var scale = Field(stream, mdhd, Field(stream, mdhd, 0) >> 24 == 1 ? 20 : 12);
            var handler = Find(stream, media, "hdlr");
            if (id == 0 || scale == 0 || version > 1 || tracks.ContainsKey(id)) throw new InvalidDataException();
            tracks.Add(id, new Track(FourCC(Field(stream, handler, 8)), scale));
        }
        foreach (var defaults in Children(stream, Find(stream, movie, "mvex")).Where(b => b.Type == "trex"))
        {
            if (!tracks.TryGetValue(Field(stream, defaults, 4), out var track)) throw new InvalidDataException();
            track.Duration = Field(stream, defaults, 12);
            track.Size = Field(stream, defaults, 16);
        }
        return tracks;
    }

    // Per-sample size and duration override fragment defaults, then track defaults.
    // Reject a shortened mdat even if its own length has already been patched on disk.
    private static long ReadTrack(Stream stream, Box fragment, Dictionary<uint, Track> tracks, FragmentedMovie part)
    {
        var header = Find(stream, fragment, "tfhd");
        uint flags = Field(stream, header, 0);
        if (!tracks.TryGetValue(Field(stream, header, 4), out var track)) throw new InvalidDataException();
        int offset = 8 + ((flags & 1) != 0 ? 8 : 0) + ((flags & 2) != 0 ? 4 : 0);
        uint duration = (flags & 8) != 0 ? Field(stream, header, offset) : track.Duration;
        if ((flags & 8) != 0) offset += 4;
        uint size = (flags & 16) != 0 ? Field(stream, header, offset) : track.Size;
        long bytes = 0;
        foreach (var run in Children(stream, fragment).Where(b => b.Type == "trun"))
        {
            uint mask = Field(stream, run, 0);
            uint count = Field(stream, run, 4);
            int start = 8 + ((mask & 1) != 0 ? 4 : 0) + ((mask & 4) != 0 ? 4 : 0);
            int fields = 0;
            for (uint flag = 0x100; flag <= 0x800; flag <<= 1)
                if ((mask & flag) != 0) fields++;
            if (count > 1_000_000 || start + count * fields * 4L > run.End - run.Body) throw new InvalidDataException();
            stream.Position = run.Body + start;
            long ticks = 0;
            for (int i = 0; i < count; i++)
            {
                ticks += (mask & 0x100) != 0 ? Read32(stream) : duration;
                bytes += (mask & 0x200) != 0 ? Read32(stream) : size;
                if ((mask & 0x400) != 0) Read32(stream); // sample flags
                if ((mask & 0x800) != 0) Read32(stream); // composition time offset
            }
            if (track.Kind == "vide")
            {
                part.Frames += count;
                part.VideoSeconds += (double)ticks / track.Scale;
            }
            if (track.Kind == "soun")
            {
                part.AudioSamples += count;
                part.AudioSeconds += (double)ticks / track.Scale;
            }
        }
        return bytes;
    }

    internal static FragmentedMovie Inspect(Stream stream)
    {
        var result = new FragmentedMovie();
        Dictionary<uint, Track> tracks = null;
        FragmentedMovie part = null;
        bool fileType = false;
        long bytes = 0;
        uint? sequence = null;
        try
        {
            foreach (var box in Children(stream, new Box("root", 0, stream.Length)))
            {
                switch (box.Type)
                {
                    case "ftyp":
                        if (fileType) throw new InvalidDataException();
                        fileType = true;
                        break;
                    case "moov":
                        if (!fileType || tracks != null) throw new InvalidDataException();
                        tracks = Tracks(stream, box);
                        break;
                    case "moof":
                        if (tracks == null || part != null) throw new InvalidDataException();
                        uint number = Field(stream, Find(stream, box, "mfhd"), 4);
                        if (sequence.HasValue && number != sequence.Value + 1) throw new InvalidDataException();
                        sequence = number;
                        part = new FragmentedMovie();
                        bytes = 0;
                        foreach (var fragment in Children(stream, box).Where(b => b.Type == "traf"))
                            bytes += ReadTrack(stream, fragment, tracks, part);
                        break;
                    case "mdat":
                        if (part == null || part.Frames + part.AudioSamples == 0 ||
                            bytes < part.Frames + part.AudioSamples || bytes > box.End - box.Body)
                            throw new InvalidDataException();
                        result.Frames += part.Frames;
                        result.AudioSamples += part.AudioSamples;
                        result.VideoSeconds += part.VideoSeconds;
                        result.AudioSeconds += part.AudioSeconds;
                        result.LastFragment = box.End;
                        part = null;
                        break;
                }
            }
            result.Complete = part == null && result.Frames > 0 && result.VideoSeconds > 0;
        }
        catch (InvalidDataException) { /* An incomplete tail leaves earlier fragments intact. */ }
        return result;
    }

    internal static FragmentedMovie Recover(string original, string destination)
    {
        using var input = File.Open(original, FileMode.Open, FileAccess.Read, FileShare.Read);
        var movie = Inspect(input);
        if (movie.Frames == 0)
            throw new InvalidDataException("No complete video fragment was found. The original was kept.");
        var staging = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var output = File.Open(staging, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                input.Position = 0;
                var buffer = new byte[128 * 1024];
                for (long left = movie.LastFragment; left > 0;)
                {
                    int count = input.Read(buffer, 0, (int)Math.Min(left, buffer.Length));
                    if (count == 0) throw new EndOfStreamException();
                    output.Write(buffer, 0, count);
                    left -= count;
                }
                output.Flush(true);
            }
            File.Move(staging, destination);
            return movie;
        }
        finally { File.Delete(staging); }
    }
}
