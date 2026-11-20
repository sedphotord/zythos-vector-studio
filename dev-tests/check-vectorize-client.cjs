const assert = require("node:assert/strict");
const { Module } = require("node:module");
const { buildSync } = require("esbuild");
const { createCanvas } = require("@napi-rs/canvas");
const workers = [];
global.Worker = class {
  constructor() {
    this.messages = [];
    this.terminated = false;
    workers.push(this);
  }
  postMessage(message) {
    this.messages.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  receive(message) {
    this.onmessage({ data: message });
  }
};
const built = buildSync({
  entryPoints: ["src/engine/vectorizeClient.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  define: { "import.meta.url": '"file:///workspace/vectorizeClient.js"' },
});
const moduleClient = new Module("vector-client");
moduleClient._compile(built.outputFiles[0].text, "vector-client.cjs");
const { vectorizeInBackground, cancelVectorizationPrefetch } = moduleClient.exports;
async function main() {
  const source = createCanvas(64, 64),
    events = [];
  const first = vectorizeInBackground(
    source,
    { removeBg: false },
    1,
    null,
    null,
    (p) => events.push(p),
  );
  const worker = workers[0],
    one = worker.messages[0];
  worker.receive({ id: one.id, progress: { phase: "background" } });
  assert.equal(events.length, 1);
  const second = vectorizeInBackground(
    source,
    { removeBg: true },
    1,
    null,
    null,
  );
  assert.equal(worker.messages[1].cancel, true);
  worker.receive({ id: one.id, ok: true, cancelled: true });
  assert.equal(await first, null);
  const two = worker.messages[2];
  assert.equal(
    two.source,
    undefined,
    "same-source background change transferred the pixels again",
  );
  worker.receive({ id: one.id, progress: { phase: "fitting" } });
  assert.equal(events.length, 1, "stale worker progress was delivered");
  worker.receive({ id: two.id, ok: true, result: { svgString: "second" } });
  assert.equal((await second).svgString, "second");
  const abandoned = vectorizeInBackground(
    source,
    { removeBg: false },
    1,
    null,
    null,
  );
  const different = createCanvas(80, 80);
  const latest = vectorizeInBackground(
    different,
    { removeBg: true },
    2,
    null,
    null,
  );
  assert.equal(await abandoned, null);
  assert.equal(worker.terminated, true, "old image processing was not stopped");
  const replacement = workers[1],
    last = replacement.messages[0];
  assert.equal(last.source.width, 80);
  replacement.receive({
    id: last.id,
    ok: true,
    result: { svgString: "latest" },
  });
  assert.equal((await latest).svgString, "latest");
  const warming=vectorizeInBackground(source,{},10,null,null,undefined,true);
  const warmingWorker=workers.at(-1);
  const urgent=vectorizeInBackground(source,{},10,null,null);
  assert.equal(await warming,null);
  assert.equal(warmingWorker.terminated,true,'speculative work delayed an interactive request');
  const urgentWorker=workers.at(-1),urgentMessage=urgentWorker.messages[0];
  const before=urgentWorker.messages.length;
  assert.equal(await vectorizeInBackground(source,{},10,null,null,undefined,true),null);
  assert.equal(urgentWorker.messages.length,before,'warm-up interrupted foreground work');
  urgentWorker.receive({id:urgentMessage.id,ok:true,result:{svgString:'urgent'}});assert.equal((await urgent).svgString,'urgent');
  const dropped=vectorizeInBackground(source,{},10,null,null,undefined,true);cancelVectorizationPrefetch();assert.equal(await dropped,null);
  const failedWarm=vectorizeInBackground(source,{},10,null,null,undefined,true);
  const warn=console.warn;console.warn=()=>{};workers.at(-1).onerror({message:'speculative worker failed'});console.warn=warn;
  assert.equal(await failedWarm,null,'a failed background worker fell back to tracing on the UI thread');
  global.Worker = class {
    constructor() {
      throw new Error("Worker unavailable");
    }
  };
  global.OffscreenCanvas = function (w, h) {
    return createCanvas(w, h);
  };
  const fallbackModule = new Module("fallback-client");
  fallbackModule._compile(built.outputFiles[0].text, "fallback-client.cjs");
  const fallback = fallbackModule.exports.vectorizeInBackground;
  assert.equal(await fallback(source,{},1,null,null,undefined,true),null,'speculation ran on the UI thread');
  const superseded = fallback(
    source,
    {
      presetId: "logo",
      colorCount: 0,
      curveSmoothing: 70,
      pathPrecision: 8,
      minArea: 8,
      cornerAngle: 50,
      preBlur: 0,
      removeBg: false,
      antiGap: true,
      monochromeMode: false,
    },
    3,
    null,
    null,
  );
  const final = fallback(
    source,
    {
      presetId: "logo",
      colorCount: 0,
      curveSmoothing: 70,
      pathPrecision: 8,
      minArea: 8,
      cornerAngle: 50,
      preBlur: 0,
      removeBg: true,
      antiGap: true,
      monochromeMode: false,
    },
    3,
    null,
    null,
  );
  assert.equal(
    await superseded,
    null,
    "main-thread fallback did not cancel stale work",
  );
  assert.ok((await final).svgString.includes("<svg"));
  console.log(
    "Verified progress routing, same-image cancellation, pixel reuse and immediate worker replacement for a new image.",
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
