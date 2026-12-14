import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config, randomId } from "../server/auth.mjs";
import { start } from "../server/index.mjs";
import {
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
import { readFileSync, writeFileSync } from "node:fs";
const arg=(name)=>process.argv[process.argv.indexOf(name)+1];
const mode=readFileSync(arg("-m"),"utf8");
const prefix=arg("-of"), cwd=process.cwd();
if (process.env.PUBLISH_KEY || process.env.OWNVERO_WHISPER_CLI || !arg("-f").endsWith("audio.wav")) process.exit(3);
writeFileSync(${JSON.stringify(marker)},JSON.stringify({cwd,language:arg("-l")}));
if(mode==="wait")setTimeout(()=>{},10000);
else if(mode==="fail")process.exit(2);
else writeFileSync(prefix+".srt",mode==="large"?"X".repeat(1024**2+1):"1\\n00:00:00,000 --> 00:00:00,480\\nGenerated cue\\n");
`,
    { mode: 0o700 },
  );
  const vars = {
    OWNVERO_WHISPER_CLI: cli,
    OWNVERO_WHISPER_MODEL: model,
    OWNVERO_WHISPER_LANGUAGE: "auto",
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

// Named models come from a pinned list and are hashed before each use. A
// deterministic CLI stands in for whisper-cli and writes -ojf style output.
test(
  "Installed models are chosen by name and constrain the spoken language",
  fixture,
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ownvero-model-choice-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const models = join(dir, "data", "models");
    mkdirSync(models, { recursive: true });
    const weights = { tiny: "multilingual", "tiny.en": "english" };
    const list = {};
    for (const [name, text] of Object.entries(weights)) {
      writeFileSync(join(models, "ggml-" + name + ".bin"), text);
      list[name] = {
        bytes: text.length,
        sha256: createHash("sha256").update(text).digest("hex"),
        multilingual: !name.endsWith(".en"),
      };
    }
    list.base = { ...list.tiny, sha256: "0".repeat(64) };
    const cli = join(dir, "fake-whisper.mjs"),
      marker = join(dir, "arguments.json");
    writeFileSync(
      cli,
      `#!${process.execPath}
import { readFileSync, writeFileSync } from "node:fs";
const arg=(name)=>process.argv[process.argv.indexOf(name)+1];
const language=arg("-l"), prefix=arg("-of");
writeFileSync(${JSON.stringify(marker)},JSON.stringify({language,model:readFileSync(arg("-m"),"utf8"),full:process.argv.includes("-ojf")}));
writeFileSync(prefix+".srt","1\\n00:00:00,000 --> 00:00:00,400\\nHallo\\n");
const token=(text,from,to,p)=>({text,offsets:{from,to},p});
writeFileSync(prefix+".json",JSON.stringify({result:{language:language==="auto"?"de":language},transcription:[{offsets:{from:0,to:400},text:" Hallo Welt",tokens:[token("[_BEG_]",0,0,0.9),token(" Hallo",0,200,0.9),token(" Welt",200,400,0.3)]}]}));
`,
      { mode: 0o700 },
    );
    const handler = (env, options = {}) =>
      localTranscription(
        { host: "127.0.0.1", data: join(dir, "data"), ...options },
        { OWNVERO_WHISPER_CLI: cli, ...env },
        list,
      );
    let current = handler({});
    const server = createServer(async (req, res) => {
      const reply = (value, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const body = async () => {
        const parts = [];
        for await (const part of req) parts.push(part);
        return Buffer.concat(parts);
      };
      try {
        reply(
          await current(
            req,
            res,
            body,
            () => true,
            async () => JSON.parse(await body()),
          ),
        );
      } catch (error) {
        reply({ error: error.message }, error.status ?? 500);
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const base = "http://127.0.0.1:" + server.address().port;
    const call = (headers) =>
      fetch(base + "/api/transcription", {
        method: headers ? "POST" : "GET",
        headers: { Origin: base, "Content-Type": "audio/wav", ...headers },
        body: headers ? tone() : undefined,
      });
    assert.deepEqual(await (await call()).json(), {
      available: true,
      language: "auto",
      model: "tiny",
      models: [
        { name: "tiny", multilingual: true },
        { name: "tiny.en", multilingual: false },
      ],
    });
    const used = () => JSON.parse(readFileSync(marker, "utf8"));
    const german = await call({ "X-Ownvero-Language": "de" });
    assert.equal(german.status, 200);
    const result = await german.json();
    assert.deepEqual(used(), {
      language: "de",
      model: "multilingual",
      full: true,
    });
    assert.equal(result.language, "de");
    assert.match(result.captions, /Hallo/);
    assert.deepEqual(result.cues, [
      {
        start: 0,
        end: 0.4,
        text: "Hallo Welt",
        confidence: 0.6,
        words: [
          { start: 0, end: 0.2, text: "Hallo", confidence: 0.9 },
          { start: 0.2, end: 0.4, text: "Welt", confidence: 0.3 },
        ],
      },
    ]);
    const detected = await call({ "X-Ownvero-Language": "auto" });
    assert.equal((await detected.json()).language, "de");
    assert.equal(used().language, "auto");
    // English-only weights always receive "en" and refuse other languages.
    for (const language of ["auto", "en"]) {
      const english = await call({
        "X-Ownvero-Model": "tiny.en",
        "X-Ownvero-Language": language,
      });
      assert.equal(english.status, 200);
      assert.deepEqual(used(), {
        language: "en",
        model: "english",
        full: true,
      });
    }
    for (const headers of [
      { "X-Ownvero-Model": "tiny.en", "X-Ownvero-Language": "de" },
      { "X-Ownvero-Model": "../tiny" },
      { "X-Ownvero-Model": "/etc/passwd" },
      { "X-Ownvero-Model": "configured" },
      { "X-Ownvero-Model": "large" },
    ])
      assert.equal((await call(headers)).status, 400, JSON.stringify(headers));
    // Listed but unverified weights cannot be used.
    assert.equal((await call({ "X-Ownvero-Model": "base" })).status, 409);
    await delay(20); // let the modification time advance past the cache entry
    writeFileSync(join(models, "ggml-tiny.bin"), "multilinguaL");
    assert.equal((await call({ "X-Ownvero-Model": "tiny" })).status, 409);
    assert.deepEqual((await (await call()).json()).models, [
      { name: "tiny.en", multilingual: false },
    ]);
    await delay(20);
    writeFileSync(join(models, "ggml-tiny.bin"), "multilingual");
    // An instance-wide language still applies to every model.
    current = handler({ OWNVERO_WHISPER_LANGUAGE: "en" });
    assert.equal(
      (await call({ "X-Ownvero-Model": "tiny", "X-Ownvero-Language": "fr" }))
        .status,
      400,
    );
    assert.equal(
      (await call({ "X-Ownvero-Model": "tiny", "X-Ownvero-Language": "en" }))
        .status,
      200,
    );
    // A configured path stays available beside installed names.
    const configured = join(dir, "custom.bin");
    writeFileSync(configured, "custom");
    current = handler({ OWNVERO_WHISPER_MODEL: configured });
    assert.equal((await (await call()).json()).model, "configured");
    assert.equal((await call({})).status, 200);
    assert.equal(used().model, "custom");
    // Model management shares the loopback-only boundary.
    current = handler({}, { publicOrigin: "https://example.org" });
    for (const path of ["/api/transcription", "/api/transcription/models"])
      assert.equal(
        (await fetch(base + path, { headers: { Origin: base } })).status,
        403,
      );
  },
);
