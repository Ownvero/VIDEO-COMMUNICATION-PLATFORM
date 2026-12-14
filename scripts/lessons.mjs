// Original, locally generated motion studies. Export need only be repeated
// when changing the artwork. No remote media, fonts or device inputs.
import { chromium } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { withDuration } from "../src/webm.ts";
const browser = await chromium.launch({ executablePath: process.env.OWNVERO_CHROMIUM || undefined });
const page = await browser.newPage();
await page.exposeFunction("asset", async (name, base64) => {
  let data = Buffer.from(base64.split(",").at(-1), "base64");
  if (name.endsWith(".webm")) {
    const blob = await withDuration(
      new Blob([data], { type: "video/webm" }),
      8,
    );
    data = Buffer.from(await blob.arrayBuffer());
  }
  await writeFile("public/" + name, data);
  console.log(name, data.length);
});
try {
  await page.evaluate(async (postersOnly) => {
    const pi = Math.PI,
      tau = 2 * pi;
    const c = document.createElement("canvas"),
      g = c.getContext("2d");
    c.width = 1800;
    c.height = 620;
    function fill(col) {
      g.fillStyle = col;
      g.fillRect(0, 0, c.width, c.height);
    }
    function noise(seed, amplitude) {
      const pixels = g.getImageData(0, 0, c.width, c.height);
      for (let j = 0; j < pixels.data.length; j += 4) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        const delta = (seed / 4294967296 - 0.5) * amplitude;
        for (let k = 0; k < 3; k++) pixels.data[j + k] += delta;
      }
      g.putImageData(pixels, 0, 0);
    }
    const stops = (grad, colors) => {
      colors.forEach(([k, v]) => grad.addColorStop(k, v));
      return grad;
    };
    const ring = (w, h, r, d) => {
      g.beginPath();
      g.roundRect(-w, -h, w * 2, h * 2, r);
      g.roundRect(-w + d, -h + d, (w - d) * 2, (h - d) * 2, r - d);
      g.fill("evenodd");
    };
    fill("#121215");
    const light = g.createRadialGradient(1200, 355, 0, 1200, 355, 810);
    fill(
      stops(light, [
        [0, "#ec472f"],
        [0.47, "#76251c"],
        [0.86, "#231416"],
        [1, "#121215"],
      ]),
    );
    // Glowing edge-lit lamellae, each with a darker extruded side.
    for (let i = 0; i < 31; i++) {
      const v = i / 30;
      g.save();
      g.translate(1440 - 368 * v, 60 + 525 * v);
      g.rotate(-0.9 - 0.28 * Math.sin(v * pi));
      g.scale(1, 0.53);
      const h = 430 - 40 * v,
        w = 560 - 48 * v,
        r = h * 0.84,
        d = 175;
      for (let z = 22; z >= 0; z -= 2) {
        g.save();
        g.translate(z, -z * 1.85);
        const material = g.createConicGradient(-2, 0, 0);
        g.fillStyle = stops(
          material,
          z > 0
            ? [
                [0, "#ea2b0c"],
                [0.09, "#521411"],
                [0.19, "#180d0f"],
                [0.3, "#050508"],
                [0.52, "#43130f"],
                [0.65, "#f64019"],
                [0.74, "#ff9072"],
                [0.82, "#60110e"],
                [0.94, "#230e0d"],
                [1, "#ea2b0c"],
              ]
            : [
                [0, "#fff3cf"],
                [0.04, "#ff6a3a"],
                [0.12, "#ff3c0d"],
                [0.18, "#b62710"],
                [0.235, "#491919"],
                [0.32, "#240f12"],
                [0.47, "#6a1712"],
                [0.58, "#ff4015"],
                [0.66, "#ff9964"],
                [0.7, "#fff4c4"],
                [0.73, "#ffa278"],
                [0.8, "#ff4516"],
                [0.91, "#ff3404"],
                [0.98, "#ffb173"],
                [1, "#fff3cf"],
              ],
        );
        ring(w, h, r, d);
        if (!z) {
          g.strokeStyle = "#ffdbc1a6";
          g.lineWidth = 1.8;
          g.stroke();
          g.fillStyle = "#31060566";
          ring(w - 4, h - 4, r - 4, d - 8);
        }
        g.restore();
      }
      g.restore();
    }
    fill(
      stops(g.createLinearGradient(0, 0, 1800, 0), [
        [0, "#121215"],
        [0.19, "#121215"],
        [0.34, "#121215f2"],
        [0.47, "#121215aa"],
        [0.65, "#12121500"],
        [1, "#12121500"],
      ]),
    );
    noise(850, 9);
    await window.asset("lens.webp", c.toDataURL("image/webp", 0.965));
    if (postersOnly) return;
    c.width = 960;
    c.height = 540;
    function paint(i, t) {
      const ink = ["#fff6ec", "#172e31", "#ffebdc"][i],
        bg = ["#3732a9", "#bee7c5", "#ed4d2a"][i];
      fill(bg);
      g.save();
      g.translate(742, 290);
      if (i === 0) {
        for (let j = 24; j >= 0; j--) {
          const a = j / 24;
          g.save();
          g.translate(-130 * a, 148 * a);
          g.rotate(-0.52 - a * 0.34 + Math.sin(t * tau) * 0.18);
          g.fillStyle = stops(g.createLinearGradient(-172, 0, 188, 0), [
            [0, "#9f9ffa"],
            [0.24, "#b3befa"],
            [0.54, "#666cea"],
            [0.9, "#6558e8"],
            [1, "#292299"],
          ]);
          ring(197, 221, 92, 58);
          g.lineWidth = 1.5;
          g.strokeStyle = "#23208e";
          g.stroke();
          g.restore();
        }
      } else if (i === 1) {
        for (let j = 0; j < 19; j++) {
          g.save();
          g.rotate((j * tau) / 19 + ((t * tau) / 19) * 2);
          g.fillStyle = stops(g.createLinearGradient(0, -318, 0, 0), [
            [0, "#1d5339"],
            [0.3, "#248062"],
            [0.74, "#54b497"],
            [1, "#d4ef7e"],
          ]);
          g.beginPath();
          g.ellipse(0, -187 + 25 * Math.sin(t * tau), 45, 134, 0, 0, tau);
          g.fill();
          g.restore();
        }
        g.fillStyle = "#1c5644";
        g.beginPath();
        g.arc(0, 0, 33, 0, tau);
        g.fill();
      } else {
        g.rotate(-0.48);
        for (let j = 0; j < 12; j++) {
          const a = t * tau + j * 0.42;
          g.beginPath();
          const x = j * 47 - 240,
            H = 86 + Math.pow(Math.cos(a), 2) * 184;
          g.roundRect(x, -H, 36, H * 2, 20);
          g.fillStyle = stops(g.createLinearGradient(x, -H, x, H), [
            [0, "#ffdf99"],
            [0.38, "#ffb06b"],
            [0.78, "#ff7540"],
            [1, "#9c291e"],
          ]);
          g.fill();
        }
      }
      g.restore();
      g.fillStyle = ink;
      g.textBaseline = "alphabetic";
      g.textAlign = "left";
      g.font = "600 20px system-ui";
      g.letterSpacing = "3px";
      g.fillText("STUDIO     /     0" + (i + 1), 52, 71);
      g.font = "650 90px system-ui";
      g.letterSpacing = "-4px";
      const lines = [
        ["Clean", "cuts"],
        ["In the", "frame"],
        ["Word", "by word"],
      ][i];
      g.fillText(lines[0], 47, 245);
      g.fillText(lines[1], 47, 333);
      g.letterSpacing = "0px";
      g.lineWidth = 2;
      g.fillRect(54, 463, 280, 2);
      g.beginPath();
      g.arc(54 + t * 280, 464, 10, 0, tau);
      g.fill();
    }
    for (let i = 0; i < 3; i++) {
      paint(i, 0);
      await window.asset(
        "lesson-" + i + ".webp",
        c.toDataURL("image/webp", 0.93),
      );
      const stream = c.captureStream(24);
      const audio = new AudioContext(),
        dest = audio.createMediaStreamDestination();
      await audio.resume();
      stream.addTrack(dest.stream.getAudioTracks()[0]);
      const recorder = new MediaRecorder(stream, {
        mimeType: "video/webm;codecs=vp8,opus",
        videoBitsPerSecond: 2000000,
      });
      const output = new Promise(
        (resolve) => (recorder.ondataavailable = (e) => resolve(e.data)),
      );
      recorder.start();
      for (let j = 0; j < 16; j++) {
        const osc = audio.createOscillator(),
          amp = audio.createGain(),
          at = audio.currentTime + j * 0.5;
        osc.frequency.value = [220, 329.628, 440, 493.88, 587.33, 659.255, 880][
          [0, 1, 4, 3, 5, 2, 4, 1][(j + i) % 8]
        ];
        amp.gain.setValueAtTime(0.0001, at);
        amp.gain.linearRampToValueAtTime(0.055, at + 0.018);
        amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.85);
        osc.connect(amp).connect(dest);
        osc.start(at);
        osc.stop(at + 0.9);
      }
      const start = performance.now();
      await new Promise((resolve) => {
        const tick = () => {
          const t = (performance.now() - start) / 8000;
          paint(i, Math.min(t, 1));
          if (t < 1) requestAnimationFrame(tick);
          else resolve();
        };
        tick();
      });
      recorder.stop();
      const blob = await output;
      const data = await new Promise((r) => {
        const reader = new FileReader();
        reader.onload = () => r(reader.result);
        reader.readAsDataURL(blob);
      });
      await window.asset("lesson-" + i + ".webm", data);
      stream.getTracks().forEach((t) => t.stop());
      await audio.close();
    }
  }, process.argv.includes("--poster"));
} finally {
  await browser.close();
}
