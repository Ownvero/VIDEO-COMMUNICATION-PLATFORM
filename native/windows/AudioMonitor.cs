using System;

namespace Ownvero;

// The capture library supplies per-endpoint peak levels even without PCM preview.
// An AAC track can consist entirely of silence if a device is missing or muted.
internal sealed class AudioMonitor(string name, string id)
{
    private volatile int lastSignal;
    private volatile bool heard;

    internal void Inspect(string source, double peak, int tick)
    {
        if (id == source && peak > 0.001)
        {
            lastSignal = tick;
            heard = true;
        }
    }

    internal string Warning(int tick, bool ended)
    {
        if (ended && heard) return "";
        if (!heard || unchecked((uint)(tick - lastSignal)) >= 5000) return "  ·  " + name + " quiet";
        return "";
    }
}
