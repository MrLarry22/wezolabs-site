// Wezo Access web demo
// Head-pose pointer + facial-gesture or dwell clicking + optional voice commands.
// All camera processing happens in this tab with Google's open-source MediaPipe Face Landmarker.

import { FaceLandmarker, FilesetResolver } from "../mediapipe/vision_bundle.mjs";

const WASM_PATH = new URL("../mediapipe/wasm", import.meta.url).href;
const LOCAL_MODEL = new URL("../models/face_landmarker.task", import.meta.url).href;
const REMOTE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const $ = (id) => document.getElementById(id);
const video = $("video"), overlay = $("overlay"), ctx = overlay.getContext("2d");
const arena = $("arena"), pointer = $("pointer"), ring = $("dwellRing");
const live = $("live"), camMsg = $("camMsg"), meter = $("gestureMeter");
const targetsEl = $("targets"), results = $("results");

const DWELL_MS = 1200, CLICK_COOLDOWN_MS = 700, ROUNDS = 8;
let landmarker = null, running = false, lastVideoTime = -1;
let neutral = null, calib = [], faceSeenAt = 0, faceLostSince = 0;
let pos = { x: 0, y: 0 }, gestureActive = false, lastClick = 0;
let dwellEl = null, dwellStart = 0, dwellLocked = false;
let test = null, lastMessage = "";

// ---------- helpers ----------
function say(msg) { if (msg !== lastMessage) { live.textContent = msg; lastMessage = msg; } }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const setting = (id) => parseFloat($(id).value);

// ---------- targets ----------
const LABELS = ["Notes", "Email", "Job portal", "Browser", "Files", "Lectures", "Music", "Settings", "Messages"];
LABELS.forEach((label, i) => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "target"; b.textContent = label; b.dataset.i = i;
  b.addEventListener("click", () => handleTarget(b, "mouse"));
  targetsEl.appendChild(b);
});
const targetButtons = [...targetsEl.querySelectorAll(".target")];

function startTest() {
  results.classList.remove("show");
  test = { round: 0, misses: 0, times: [], current: -1, shownAt: 0, gesture: $("gesture").value };
  nextTarget();
  say("Test started. Click the yellow target.");
}
function nextTarget() {
  targetButtons.forEach((b) => b.classList.remove("on", "hit"));
  let i;
  do { i = Math.floor(Math.random() * targetButtons.length); } while (i === test.current);
  test.current = i;
  targetButtons[i].classList.add("on");
  test.shownAt = performance.now();
}
function handleTarget(btn, via) {
  if (!test) { flash(btn); return; }
  if (Number(btn.dataset.i) === test.current) {
    test.times.push(performance.now() - test.shownAt);
    test.round++;
    btn.classList.remove("on"); btn.classList.add("hit");
    if (test.round >= ROUNDS) return finishTest();
    setTimeout(nextTarget, 250);
  } else {
    test.misses++;
  }
}
function flash(btn) { btn.classList.add("hit"); setTimeout(() => btn.classList.remove("hit"), 300); }
function finishTest() {
  const total = test.times.reduce((a, b) => a + b, 0) / 1000;
  const avg = total / test.times.length;
  $("resTime").textContent = total.toFixed(1) + " s";
  const gestureName = $("gesture").selectedOptions[0].textContent.toLowerCase();
  $("resDetail").textContent = `${ROUNDS} targets, ${avg.toFixed(2)} s per target on average, ${test.misses} missed click${test.misses === 1 ? "" : "s"}. Clicking with: ${gestureName}${$("dwell").checked ? " plus dwell" : ""}.`;
  test.summary = `Wezo Access demo result, ${new Date().toISOString().slice(0, 16).replace("T", " ")}\n` +
    `Total: ${total.toFixed(1)} s | Average per target: ${avg.toFixed(2)} s | Missed clicks: ${test.misses}\n` +
    `Click method: ${gestureName}${$("dwell").checked ? " + dwell" : ""} | Speed ${setting("speed")} | Steadiness ${setting("smooth")} | Gesture level ${setting("gestureLevel")}`;
  results.classList.add("show");
  targetButtons.forEach((b) => b.classList.remove("on"));
  say(`Test complete in ${total.toFixed(1)} seconds with ${test.misses} missed clicks.`);
  $("againBtn").focus();
  test.done = true;
}
$("runBtn").addEventListener("click", startTest);
$("againBtn").addEventListener("click", startTest);
$("copyBtn").addEventListener("click", async () => {
  if (!test || !test.summary) return;
  try { await navigator.clipboard.writeText(test.summary); say("Results copied."); }
  catch { say("Copy was blocked by the browser. Select the result text instead."); }
});

// ---------- camera + model ----------
async function createLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
  const attempts = [
    [LOCAL_MODEL, "GPU"], [REMOTE_MODEL, "GPU"], [LOCAL_MODEL, "CPU"], [REMOTE_MODEL, "CPU"],
  ];
  let lastErr;
  for (const [modelAssetPath, delegate] of attempts) {
    try {
      return await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath, delegate },
        outputFaceBlendshapes: true,
        runningMode: "VIDEO",
        numFaces: 1,
      });
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

$("startBtn").addEventListener("click", async () => {
  if (running) return;
  if (!window.isSecureContext) { camMsg.textContent = "The camera needs a secure address (https or localhost)."; return; }
  $("startBtn").disabled = true;
  camMsg.textContent = "Asking for camera permission";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
    video.srcObject = stream;
    await video.play();
  } catch (e) {
    $("startBtn").disabled = false;
    camMsg.textContent = e.name === "NotAllowedError"
      ? "Camera access was blocked. Allow the camera for this site in your browser settings, then press Start camera again."
      : e.name === "NotFoundError" ? "No camera was found. Connect a webcam and try again." : "The camera could not start: " + e.message;
    say(camMsg.textContent);
    return;
  }
  camMsg.textContent = "Loading the face model (about 4 MB, first time only)";
  try {
    landmarker = await createLandmarker();
  } catch (e) {
    camMsg.textContent = "The face model could not load. Check your internet connection and reload the page.";
    say(camMsg.textContent); $("startBtn").disabled = false; return;
  }
  camMsg.textContent = "";
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  running = true;
  pos = { x: arena.clientWidth / 2, y: arena.clientHeight / 2 };
  pointer.style.display = "block";
  $("centerBtn").disabled = false; $("runBtn").disabled = false;
  $("startBtn").textContent = "Camera on";
  say("Camera on. Look at the middle of the test area and hold still while Wezo sets your resting position.");
  requestAnimationFrame(loop);
});

// ---------- tracking ----------
function headPose(lm) {
  // Rotation-based pointing: where the nose sits between the cheeks (yaw) and between brow and chin (pitch).
  const nose = lm[1], left = lm[234], right = lm[454], top = lm[10], chin = lm[152];
  const yaw = (nose.x - (left.x + right.x) / 2) / Math.max(0.01, right.x - left.x);
  const pitch = (nose.y - (top.y + chin.y) / 2) / Math.max(0.01, chin.y - top.y);
  return { yaw, pitch };
}
function gestureScore(blend) {
  const s = {};
  for (const c of blend.categories) s[c.categoryName] = c.score;
  switch ($("gesture").value) {
    case "smile": return ((s.mouthSmileLeft || 0) + (s.mouthSmileRight || 0)) / 2;
    case "brows": return Math.max(s.browInnerUp || 0, ((s.browOuterUpLeft || 0) + (s.browOuterUpRight || 0)) / 2);
    case "mouth": return s.jawOpen || 0;
    default: return 0;
  }
}
function recenter() {
  neutral = null; calib = [];
  pos = { x: arena.clientWidth / 2, y: arena.clientHeight / 2 };
  say("Re-centring. Look at the middle of the test area and hold still.");
}
$("centerBtn").addEventListener("click", recenter);
document.addEventListener("keydown", (e) => { if ((e.key === "c" || e.key === "C") && running && !e.target.matches("input, select")) recenter(); });

function loop() {
  if (!running) return;
  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const r = landmarker.detectForVideo(video, performance.now());
    process(r);
  }
  requestAnimationFrame(loop);
}

function process(r) {
  const now = performance.now();
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!r.faceLandmarks || !r.faceLandmarks.length) {
    if (!faceLostSince) faceLostSince = now;
    if (now - faceLostSince > 800) say("Face not found. Move into the light and face the camera.");
    return;
  }
  faceLostSince = 0;
  const lm = r.faceLandmarks[0];

  // light visual feedback on the camera preview
  ctx.fillStyle = "rgba(207,195,247,0.9)";
  for (let i = 0; i < lm.length; i += 7) { ctx.beginPath(); ctx.arc(lm[i].x * overlay.width, lm[i].y * overlay.height, 1.6, 0, 7); ctx.fill(); }
  ctx.fillStyle = "#FFC83D";
  ctx.beginPath(); ctx.arc(lm[1].x * overlay.width, lm[1].y * overlay.height, 5, 0, 7); ctx.fill();

  const pose = headPose(lm);

  // calibrate resting position from ~20 steady frames
  if (!neutral) {
    calib.push(pose);
    if (calib.length >= 20) {
      neutral = { yaw: calib.reduce((a, p) => a + p.yaw, 0) / calib.length, pitch: calib.reduce((a, p) => a + p.pitch, 0) / calib.length };
      say("Ready. Move your head to steer. Press Start the 8-target test when you're ready.");
    }
    return;
  }

  const score = r.faceBlendshapes && r.faceBlendshapes[0] ? gestureScore(r.faceBlendshapes[0]) : 0;
  const level = setting("gestureLevel");
  meter.style.width = Math.round(clamp(score / Math.max(level, 0.01), 0, 1) * 100) + "%";
  const lockPointer = $("gesture").value !== "none" && score > level * 0.6; // hold the pointer still while a click gesture forms

  const W = arena.clientWidth, H = arena.clientHeight, speed = setting("speed"), alpha = setting("smooth");
  const tx = W / 2 - (pose.yaw - neutral.yaw) * speed * W;
  const ty = H / 2 + (pose.pitch - neutral.pitch) * speed * 1.8 * H;
  if (!lockPointer) {
    pos.x += (clamp(tx, 8, W - 8) - pos.x) * alpha;
    pos.y += (clamp(ty, 8, H - 8) - pos.y) * alpha;
  }
  pointer.style.transform = `translate(${pos.x}px, ${pos.y}px)`;

  // gesture click (rising edge)
  if ($("gesture").value !== "none") {
    if (score >= level && !gestureActive && now - lastClick > CLICK_COOLDOWN_MS) { gestureActive = true; clickAtPointer("gesture"); }
    else if (score < level * 0.7) gestureActive = false;
  }

  // dwell click
  const el = elementAtPointer();
  if ($("dwell").checked && el && el.classList.contains("target")) {
    if (el !== dwellEl) { dwellEl = el; dwellStart = now; dwellLocked = false; }
    const p = dwellLocked ? 0 : clamp((now - dwellStart) / DWELL_MS, 0, 1);
    ring.style.strokeDashoffset = String(126 * (1 - p));
    if (p >= 1 && !dwellLocked && now - lastClick > CLICK_COOLDOWN_MS) { dwellLocked = true; clickAtPointer("dwell"); }
  } else {
    dwellEl = null; ring.style.strokeDashoffset = "126";
  }
}

function elementAtPointer() {
  const rect = arena.getBoundingClientRect();
  return document.elementFromPoint(rect.left + pos.x, rect.top + pos.y);
}
function clickAtPointer(via) {
  lastClick = performance.now();
  pointer.classList.add("clicking");
  setTimeout(() => pointer.classList.remove("clicking"), 180);
  const el = elementAtPointer();
  if (results.classList.contains("show")) { if (el && el.tagName === "BUTTON") el.click(); return; }
  if (el && el.classList.contains("target")) handleTarget(el, via);
  else if (test && !test.done) test.misses++;
}

// ---------- voice (experimental) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
$("voice").addEventListener("change", () => {
  if (!$("voice").checked) { if (recog) { recog.onend = null; recog.stop(); recog = null; } say("Voice commands off."); return; }
  if (!SR) { $("voice").checked = false; say("This browser has no speech recognition. Try Chrome or Edge."); return; }
  recog = new SR();
  recog.lang = $("voiceLang").value; recog.continuous = true; recog.interimResults = false;
  recog.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript.toLowerCase();
      if (/bonyeza|click|clique/.test(t)) clickAtPointer("voice");
      else if (/katikati|cent(re|er)/.test(t)) recenter();
      else if (/anza|start/.test(t)) startTest();
    }
  };
  recog.onerror = (e) => { if (e.error === "not-allowed") { $("voice").checked = false; say("Microphone access was blocked."); } };
  recog.onend = () => { if ($("voice").checked && recog) try { recog.start(); } catch {} };
  try { recog.start(); say("Listening for voice commands."); } catch {}
});
$("voiceLang").addEventListener("change", () => { if ($("voice").checked) { $("voice").checked = false; $("voice").dispatchEvent(new Event("change")); $("voice").checked = true; $("voice").dispatchEvent(new Event("change")); } });
