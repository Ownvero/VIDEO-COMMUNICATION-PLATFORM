import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config, randomId } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import {
  captionScores,
  localTranscription,
  validateSpeechAudio,
} from "../server/transcription.mjs";

function tone() {
  const b = Buffer.alloc(44 + 16000);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  for (let i = 44; i < b.length; i += 2)
    b.writeInt16LE(Math.round(6000 * Math.sin(i * 0.0432)), i);
  return b;
}

test("Only bounded fixed-layout mono PCM is eligible for local processing", () => {
  validateSpeechAudio(tone());
  assert.throws(() => validateSpeechAudio(Buffer.alloc(0)), { status: 415 });
  assert.throws(() => validateSpeechAudio(Buffer.alloc(44 + 32000 * 600 + 2)), {
    status: 413,
  });
  assert.throws(() => validateSpeechAudio(tone().fill(0, 44)), { status: 422 });
  assert.throws(
    () =>
      validateSpeechAudio(
        Buffer.concat([tone(), Buffer.from("extra metadata")]),
      ),
    { status: 415 },
  );
  for (const position of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const audio = tone();
    audio[position] ^= 1;
    assert.throws(() => validateSpeechAudio(audio), { status: 415 });
  }
});

test("Public origins, proxies and non-loopback interfaces cannot enable the CLI", async () => {
  const req = {
    method: "GET",
    socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
  };
  const local = { host: "127.0.0.1" };
  const disabled = localTranscription(local, {});
  assert.deepEqual(await disabled(req), { available: false });
  await assert.rejects(disabled({ ...req, method: "POST" }), { status: 503 });
  await assert.rejects(
    disabled({ ...req, socket: { ...req.socket, remoteAddress: "192.0.2.2" } }),
    { status: 403 },
  );
  await assert.rejects(
    localTranscription(
      { ...local, publicOrigin: "https://example.org" },
      {},
    )(req),
    { status: 403 },
  );
  await assert.rejects(localTranscription({ host: "0.0.0.0" }, {})(req), {
    status: 403,
  });
});

// A deterministic child process verifies argument handling and cleanup without a model.
// The optional browser acceptance test separately runs the real whisper.cpp executable.
const fixture = {
  skip: process.platform === "win32" || /\s/.test(process.execPath),
};
async function launch(t) {
  const dir = mkdtempSync(join(tmpdir(), "ownvero-caption-test-"));
  const model = join(dir, "dummy model");
  const cli = join(dir, "caption test.mjs");
  const marker = join(dir, "check");
  const key = randomId();
  writeFileSync(model, "ok");
  writeFileSync(
    cli,
    `#!${process.execPath}
import { readFileSync, renameSync, writeFileSync } from "node:fs";
const arg=(name)=>process.argv[process.argv.indexOf(name)+1];
const mode=readFileSync(arg("-m"),"utf8");
const prefix=arg("-of"), cwd=process.cwd();
if (process.env.PUBLISH_KEY || process.env.OWNVERO_WHISPER_CLI || !arg("-f").endsWith("audio.wav")) process.exit(3);
const markerPath = ${JSON.stringify(marker)};
writeFileSync(markerPath+".tmp",JSON.stringify({cwd,language:arg("-l")}));
renameSync(markerPath+".tmp",markerPath);
if(mode==="wait")setTimeout(()=>{},10000);
else if(mode==="fail")process.exit(2);
else if(mode==="score") {
 if (!process.argv.includes("-ojf")) process.exit(5);
 writeFileSync(prefix+".srt","1\\n00:00:00,000 --> 00:00:07,000\\nGenerated cue\\n");
 writeFileSync(prefix+".json",JSON.stringify({
   params:{model:arg("-m")},systeminfo:cwd,
   transcription:[{offsets:{from:0,to:7000}, text:" Generated cue",tokens:[
     {id:50363,text:"[_BEG_]",p:1},
     {id:13,text:" Generated",p:0.9},
     {id:15,text:" cue",p:0.1},
   ]}]
 }));
}
else writeFileSync(prefix+".srt",mode==="large"?"X".repeat(1024**2+1):"1\\n00:00:00,000 --> 00:00:00,480\\nGenerated cue\\n");
`,
    { mode: 0o700 },
  );
  const vars = {
    OWNVERO_WHISPER_CLI: cli,
    OWNVERO_WHISPER_MODEL: model,
    OWNVERO_WHISPER_LANGUAGE: "auto",
    OWNVERO_WHISPER_DIR: "",
  };
  const saved = Object.entries(vars).map(([k]) => [k, process.env[k]]);
  let server;
  t.after(async () => {
    if (server) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      await server.closedDatabase;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  try {
    Object.assign(process.env, vars);
    server = await start(
      config({ PORT: "0", PUBLISH_KEY: key, DATA_DIR: join(dir, "database") }),
    );
  } finally {
    for (const [name, value] of saved)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
  const base = "http://127.0.0.1:" + server.address().port;
  const path = base + "/api/transcription";
  const request = async (body, headers = {}, signal) =>
    fetch(path, {
      method: body ? "POST" : "GET",
      headers: {
        "X-Ownvero": "1",
        Origin: base,
        "Content-Type": "audio/wav",
        ...headers,
      },
      body,
      signal,
    });
  assert.equal((await request()).status, 401);
  assert.equal((await request(tone())).status, 401);
  const auth = await fetch(base + "/api/session", {
    method: "POST",
    headers: {
      "X-Ownvero": "1",
      "Content-Type": "application/json",
      Origin: base,
    },
    body: JSON.stringify({ key }),
  });
  assert.equal(auth.status, 200);
  const cookie = auth.headers.get("set-cookie").split(";")[0];
  return {
    mode: (value) => writeFileSync(model, value),
    marker,
    call: (body, headers, signal) =>
      request(body, { cookie, ...headers }, signal),
  };
}

test(
  "Authenticated service validates the request and removes audio after success or error",
  fixture,
  async (t) => {
    const { mode, marker, call } = await launch(t);
    const status = await call();
    assert.match(status.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await status.json(), {
      available: true,
      language: "auto",
    });
    assert.equal(
      (await call(tone(), { "X-Forwarded-For": "127.0.0.1" })).status,
      403,
    );
    assert.equal(
      (await call(tone(), { Origin: "https://example.org" })).status,
      403,
    );
    assert.equal((await call(tone(), { "X-Ownvero": "" })).status, 403);
    assert.equal(
      (await call(tone(), { "X-Ownvero-Model": "../tiny" })).status,
      400,
    );
    assert.equal(
      (await call(tone(), { "X-Ownvero-Language": "en --translate" })).status,
      400,
    );
    assert.equal(
      (await call(tone(), { "Content-Type": "audio/mp4" })).status,
      415,
    );
    assert.equal((await call(Buffer.from("RIFF"))).status, 415);
    assert.equal((await call(tone().fill(0, 44))).status, 422);
    assert.equal(existsSync(marker), false);
    const result = await call(tone(), { "X-Ownvero-Language": "en" });
    assert.equal(result.status, 200);
    assert.match((await result.json()).captions, /Generated cue/);
    const success = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(success.language, "en");
    assert.equal(existsSync(success.cwd), false);
    for (const value of ["fail", "large"]) {
      mode(value);
      const response = await call(tone());
      assert.equal(response.status, 502);
      const { cwd } = JSON.parse(readFileSync(marker, "utf8"));
      assert.equal(existsSync(cwd), false);
      assert.equal((await response.text()).includes(cwd), false);
    }
  },
);

async function waitFor(condition) {
  for (let i = 0; i < 150; i++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail("Child process transition timed out.");
}
test(
  "A disconnected tab and recognition deadline release the single job slot",
  fixture,
  async (t) => {
    const { mode, marker, call } = await launch(t);
    mode("wait");
    const controller = new AbortController();
    const active = call(tone(), {}, controller.signal);
    await waitFor(() => existsSync(marker));
    const { cwd } = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal((await call(tone())).status, 429);
    controller.abort();
    await assert.rejects(active, { name: "AbortError" });
    await waitFor(() => !existsSync(cwd));
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const mock = t.mock.method(AbortSignal, "timeout", (ms) =>
      timeout(ms === 300000 ? 350 : ms),
    );
    const expired = await call(tone());
    assert.equal(expired.status, 504);
    mock.mock.restore();
    assert.equal(
      existsSync(JSON.parse(readFileSync(marker, "utf8")).cwd),
      false,
    );
    mode("ok");
    assert.equal((await call(tone())).status, 200);
  },
);

test("Caption scores align words with split tokens and exclude punctuation, controls and unaligned metadata", () => {
  const cues = [{ start: 1.5, end: 3, text: "mélange, next." }];
  const metadata = {
    result: { language: "fr" },
    transcription: [
      {
        text: " mélange, next.",
        offsets: { from: 1500 },
        tokens: [
          { id: 50363, text: "[_BEG_]", p: 0 },
          { id: 3, text: " mé", p: 1 },
          { id: 7, text: "lange", p: 0.5 },
          { id: 11, text: ",", p: 0.7 },
          { id: 20, text: " next", p: 0.25 },
          { id: 4, text: ".", p: 0 },
        ],
      },
    ],
  };
  assert.deepEqual(captionScores(cues, metadata), [
    {
      score: 0.5,
      words: [
        { word: "mélange", score: 0.75 },
        { word: "next", score: 0.25 },
      ],
    },
  ]);
  assert.equal(captionScores([{ ...cues[0], start: 0 }], metadata), undefined);
  assert.equal(
    captionScores([{ ...cues[0], text: "Different" }], metadata),
    undefined,
  );
  metadata.transcription[0].tokens[1].p = 1.1;
  assert.equal(captionScores(cues, metadata), undefined);
});

test(
  "The local API clips overrun at the last audio sample and returns only aligned probabilities",
  fixture,
  async (t) => {
    const { mode, call } = await launch(t);
    mode("score");
    const response = await call(tone());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      captions: "1\n00:00:00,000 --> 00:00:00,500\nGenerated cue\n",
      confidence: [
        {
          score: 0.5,
          words: [
            { word: "Generated", score: 0.9 },
            { word: "cue", score: 0.1 },
          ],
        },
      ],
    });
  },
);
