// A deliberately small, identical editing journey on all three engines.
// Run after npm run build and npx playwright install chromium firefox webkit.
import { chromium, firefox, webkit, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { start } from "../server/index.mjs";
import { config } from "../server/auth.mjs";
import assert from "node:assert/strict";

const dir = await mkdtemp(join(tmpdir(),"ownvero-engines-"));
const server = await start(config({DATA_DIR:dir, PORT:"0"}));
const url = "http://127.0.0.1:"+server.address().port;
const engines = { chromium, firefox, webkit };
const selected = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(engines);
const failures = [];
try {
  for (const name of selected) {
    let browser;
    const result = {name};
    try {
      const engine = engines[name];
      browser = await engine.launch({executablePath:process.env["OWNVERO_"+name.toUpperCase()]||undefined});
      result.version = browser.version();
      const page = await browser.newPage({viewport:{width:1380,height:880}});
      page.setDefaultTimeout(30000);
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      const button = name=>page.getByRole("button",{name,exact:true});
      const fits = async (width,height)=>{
        await page.setViewportSize({width,height});
        await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      };
      const capture = async label=>{
        if (process.env.OWNVERO_SHOTS)
          await page.screenshot({path:join(process.env.OWNVERO_SHOTS,name+"-"+label+".png")});
      };
      await page.goto(url);
      await expect(page.getByRole("heading",{name:"Library",exact:true})).toBeVisible({timeout:20000});
      result.capabilities = await page.evaluate(async()=>{
        const support = async (api,config) => !!(await api?.isConfigSupported?.(config).catch(()=>null))?.supported;
        const video = codec => support(globalThis.VideoEncoder,{codec,width:1280,height:720,framerate:30,bitrate:2e6});
        const audio = codec => support(globalThis.AudioEncoder,{codec,numberOfChannels:2,sampleRate:48000,bitrate:160000});
        const v = document.createElement("video");
        return {
          displayPicker: !!navigator.mediaDevices?.getDisplayMedia,
          recorder: !!globalThis.MediaRecorder,
          disk: !!navigator.storage?.getDirectory,
          mp4Playback:v.canPlayType('video/mp4; codecs="avc1.42001f,mp4a.40.2"'),
          webmPlayback:v.canPlayType('video/webm; codecs="vp9,opus"'),
          h264:await video("avc1.42001f"), vp9:await video("vp09.00.31.08"), aac:await audio("mp4a.40.2"), opus:await audio("opus")
        };
      });
      await capture("library");
      await fits(375,740);
      await capture("library-mobile");
      await fits(1380,880);
      await button("Dark theme").click();
      await expect(button("Light theme")).toBeVisible();
      await page.getByText("Trim and split clips",{exact:true}).click();
      await expect(button("Play")).toBeEnabled({timeout:20000});
      await capture("studio");
      await fits(375,740);
      await capture("studio-mobile");
      await fits(1380,880);
      await page.getByLabel("Playhead",{exact:true}).fill("1");
      await button("Split").click();
      await expect(button("Undo")).toBeEnabled();
      await expect(page.getByText("Saved locally",{exact:true})).toBeVisible();
      await page.reload();
      await expect(button("Light theme")).toBeVisible();
      await page.locator("article .open").click();
      await expect(button("Undo")).toBeEnabled({timeout:15000});
      await button("Undo").click();
      await expect(button("Redo")).toBeEnabled();
      await button("Redo").click();
      await button("Export").click();
      const plan = page.locator(".precise .plan");
      await expect(plan).not.toContainText("Checking");
      result.plan = await plan.innerText();
      const pending = page.waitForEvent("download");
      await button("Editable project").click();
      const download = await pending;
      await download.saveAs(join(dir,name+".ownvero"));
      assert.equal(await download.failure(),null);
      assert.deepEqual(errors,[]);
      result.journey="pass";
    } catch(error) {
      result.journey = "failed";
      failures.push(name);
      console.error(name,error);
    } finally {
      await browser?.close();
    }
    console.log("BROWSER",JSON.stringify(result));
  }
} finally {
  const closed=once(server,"close");
  server.close();
  await closed;
  await server.closedDatabase;
  await rm(dir,{recursive:true,force:true});
}
assert.deepEqual(failures,[]);
