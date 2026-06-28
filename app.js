const video = document.getElementById("camera");
const canvas = document.getElementById("gameCanvas");
const ctx = canvas.getContext("2d");

const cameraButton = document.getElementById("cameraButton");
const startButton = document.getElementById("startButton");
const infiniteButton = document.getElementById("infiniteButton");
const againButton = document.getElementById("againButton");
const timeValue = document.getElementById("timeValue");
const scoreValue = document.getElementById("scoreValue");
const comboValue = document.getElementById("comboValue");
const statusTitle = document.getElementById("statusTitle");
const statusText = document.getElementById("statusText");
const resultPanel = document.getElementById("resultPanel");
const resultScore = document.getElementById("resultScore");
const resultText = document.getElementById("resultText");
const trackingCard = document.getElementById("trackingCard");
const trackingStatus = document.getElementById("trackingStatus");
const debugSummary = document.getElementById("debugSummary");
const debugText = document.getElementById("debugText");

const ROUND_MS = 5000;
const COUNTDOWN_MS = 3000;
const FINISHER_START_MS = 3900;
const FINISHER_TARGET_MS = 4550;
const HIT_COOLDOWN_MS = 230;
const MIN_HIT_SPEED = 620;
const VISION_SOURCES = [
  {
    moduleUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/vision_bundle.mjs",
    wasmUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm",
  },
  {
    moduleUrl: "https://unpkg.com/@mediapipe/tasks-vision@0.10.22/vision_bundle.mjs",
    wasmUrl: "https://unpkg.com/@mediapipe/tasks-vision@0.10.22/wasm",
  },
  {
    moduleUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/vision_bundle.mjs",
    wasmUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm",
  },
];

const audioPools = {
  punch: makeAudioPool("./assets/punch.mp3", 5, 0.86),
  last: makeAudioPool("./assets/last-punch.mp3", 3, 0.95),
};

let poseLandmarker = null;
let modelReady = false;
let cameraReady = false;
let cameraLoading = false;
let modelLoading = false;
let audioUnlocked = false;
let lastVideoTime = -1;
let latestPose = null;
let lastFrameAt = performance.now();
let lastDebugSentAt = 0;
let lastPoseAt = 0;
let lastModelError = "";

const round = {
  state: "idle",
  mode: "timed",
  startedAt: 0,
  countdownStartedAt: 0,
  score: 0,
  combo: 0,
  bestPower: 0,
  hits: [],
  finisherHit: null,
  lastHitAt: 0,
  lastButtonHitAt: 0,
};

const trackers = {
  left_wrist: makeTracker(),
  right_wrist: makeTracker(),
};

const bagAnchor = {
  x: 0.68,
  y: 0.48,
};

const drag = {
  active: false,
  pointerId: null,
};

const poseHud = {
  head: document.getElementById("poseHead"),
  leftShoulder: document.getElementById("poseLeftShoulder"),
  rightShoulder: document.getElementById("poseRightShoulder"),
  leftElbow: document.getElementById("poseLeftElbow"),
  rightElbow: document.getElementById("poseRightElbow"),
  leftWrist: document.getElementById("poseLeftWrist"),
  rightWrist: document.getElementById("poseRightWrist"),
};

const poseHudLines = {
  shoulders: document.getElementById("poseShoulders"),
  leftUpper: document.getElementById("poseLeftUpper"),
  leftLower: document.getElementById("poseLeftLower"),
  rightUpper: document.getElementById("poseRightUpper"),
  rightLower: document.getElementById("poseRightLower"),
};

function makeTracker() {
  return {
    x: 0,
    y: 0,
    prevX: 0,
    prevY: 0,
    speed: 0,
    speedX: 0,
    speedY: 0,
    seen: false,
  };
}

function makeAudioPool(src, count, volume) {
  return {
    index: 0,
    items: Array.from({ length: count }, () => {
      const audio = new Audio(src);
      audio.preload = "auto";
      audio.volume = volume;
      return audio;
    }),
  };
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function size() {
  return {
    width: canvas.clientWidth,
    height: canvas.clientHeight,
  };
}

async function init() {
  resizeCanvas();
  window.addEventListener("resize", resizeCanvas);
  cameraButton.addEventListener("click", handleConnectCamera);
  startButton.addEventListener("click", handleStart);
  infiniteButton.addEventListener("click", handleInfinite);
  againButton.addEventListener("click", handleStart);
  canvas.addEventListener("pointerdown", handlePointerDown);
  canvas.addEventListener("pointermove", handlePointerMove);
  canvas.addEventListener("pointerup", handlePointerUp);
  canvas.addEventListener("pointercancel", handlePointerUp);
  window.addEventListener("keydown", (event) => {
    if (event.code === "Space") {
      event.preventDefault();
      simulateHit();
    }
  });
  requestAnimationFrame(loop);
}

async function handleConnectCamera() {
  resultPanel.hidden = true;
  await setupVision();
}

async function handleStart() {
  await startRoundMode("timed");
}

async function handleInfinite() {
  if (round.state === "playing" && round.mode === "infinite") {
    finishRound();
    return;
  }

  await startRoundMode("infinite");
}

async function startRoundMode(mode) {
  resultPanel.hidden = true;
  unlockAudio();

  if (!cameraReady || !modelReady) {
    await setupVision();
  }

  if (!cameraReady) {
    return;
  }

  if (!modelReady) {
    statusTitle.textContent = "Tracking not ready";
    statusText.textContent = "Connect Camera shows the preview, but the pose model must load before playing.";
    return;
  }

  resetRound(mode);
  round.state = "countdown";
  round.countdownStartedAt = performance.now();
  startButton.disabled = true;
  infiniteButton.disabled = true;
  startButton.textContent = "3";
  infiniteButton.textContent = mode === "infinite" ? "3" : "Infinite Mode";
  statusTitle.textContent = "COUNTDOWN";
  statusText.textContent =
    mode === "infinite"
      ? "Get ready. Infinite mode starts after 3, 2, 1."
      : "Get ready. The 5 second round starts after 3, 2, 1.";
}

async function unlockAudio() {
  if (audioUnlocked) return;

  const allAudio = [...audioPools.punch.items, ...audioPools.last.items];
  await Promise.all(
    allAudio.map(async (audio) => {
      const previousMuted = audio.muted;
      audio.muted = true;
      try {
        await audio.play();
        audio.pause();
        audio.currentTime = 0;
      } catch {
        audio.load();
      } finally {
        audio.muted = previousMuted;
      }
    }),
  );
  audioUnlocked = true;
}

function playHitSound(isLastPunch) {
  const pool = isLastPunch ? audioPools.last : audioPools.punch;
  const audio = pool.items[pool.index];
  pool.index = (pool.index + 1) % pool.items.length;
  audio.pause();
  audio.currentTime = 0;
  audio.play().catch(() => {});
}

async function setupVision() {
  await setupCamera();
  if (cameraReady) {
    await setupPoseModel();
  }
}

async function setupCamera() {
  if (cameraReady || cameraLoading) return;
  cameraLoading = true;
  cameraButton.disabled = true;
  cameraButton.textContent = "Connecting";
  statusTitle.textContent = "Camera";
  statusText.textContent = "Allow camera access in the browser prompt.";

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: "user",
      },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    cameraReady = true;
    cameraButton.textContent = "Camera On";
    statusTitle.textContent = "Camera connected";
    statusText.textContent = "Your camera preview is active. Loading pose tracking next.";
  } catch (error) {
    console.warn(error);
    statusTitle.textContent = "Camera blocked";
    statusText.textContent = "Camera access failed. Check browser permission and try Connect Camera again.";
  } finally {
    cameraLoading = false;
    cameraButton.disabled = false;
  }
}

async function setupPoseModel() {
  if (modelReady || modelLoading) return;
  modelLoading = true;
  lastModelError = "";
  startButton.disabled = true;
  startButton.textContent = "Loading";
  statusTitle.textContent = "Tracking";
  statusText.textContent = "Camera is on. Loading the pose tracking model.";

  try {
    const { visionModule, wasmUrl, sourceUrl } = await loadVisionModule();
    const { FilesetResolver, PoseLandmarker } = visionModule;
    const vision = await FilesetResolver.forVisionTasks(wasmUrl);
    poseLandmarker = await createPoseLandmarker(PoseLandmarker, vision);
    modelReady = true;
    statusTitle.textContent = "Tracking ready";
    statusText.textContent = `Tracking ready from ${new URL(sourceUrl).host}. Keep your head or shoulders and one hand in frame.`;
  } catch (error) {
    console.warn(error);
    lastModelError = error?.message || String(error);
    statusTitle.textContent = "Camera preview only";
    statusText.textContent =
      `Pose tracking failed: ${lastModelError.slice(0, 96)}`;
  } finally {
    modelLoading = false;
    startButton.disabled = false;
    startButton.textContent = "Start Round";
  }
}

async function loadVisionModule() {
  const errors = [];

  for (const source of VISION_SOURCES) {
    try {
      const visionModule = await import(source.moduleUrl);
      return {
        visionModule,
        wasmUrl: source.wasmUrl,
        sourceUrl: source.moduleUrl,
      };
    } catch (error) {
      errors.push(`${source.moduleUrl}: ${error?.message || String(error)}`);
    }
  }

  throw new Error(errors.join(" | "));
}

async function createPoseLandmarker(PoseLandmarker, vision) {
  const commonOptions = {
    modelAssetPath:
      "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task",
  };
  const taskOptions = {
    runningMode: "VIDEO",
    numPoses: 1,
    minPoseDetectionConfidence: 0.35,
    minPosePresenceConfidence: 0.35,
    minTrackingConfidence: 0.35,
  };

  try {
    return await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        ...commonOptions,
        delegate: "GPU",
      },
      ...taskOptions,
    });
  } catch (gpuError) {
    lastModelError = `GPU failed: ${gpuError?.message || String(gpuError)}`;
    return await PoseLandmarker.createFromOptions(vision, {
      baseOptions: commonOptions,
      ...taskOptions,
    });
  }
}

function resetRound(mode = "timed") {
  round.mode = mode;
  round.score = 0;
  round.combo = 0;
  round.bestPower = 0;
  round.hits = [];
  round.finisherHit = null;
  round.lastHitAt = 0;
  Object.values(trackers).forEach((tracker) => {
    Object.assign(tracker, makeTracker());
  });
  syncHud(mode === "infinite" ? null : ROUND_MS);
}

function loop(now) {
  const dt = Math.min(0.05, (now - lastFrameAt) / 1000 || 0);
  lastFrameAt = now;

  updatePose(now, dt);
  updateTrackingHud();
  updateDebug(now);
  detectButtonPunches(now);
  updateRound(now);
  draw(now);

  requestAnimationFrame(loop);
}

function updatePose(now, dt) {
  if (!poseLandmarker || !cameraReady || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    return;
  }

  if (video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;

  const result = poseLandmarker.detectForVideo(video, now);
  latestPose = result.landmarks?.[0] ?? null;
  if (!latestPose) {
    trackers.left_wrist.seen = false;
    trackers.right_wrist.seen = false;
    return;
  }
  lastPoseAt = now;

  updateTracker("left_wrist", latestPose[15], dt);
  updateTracker("right_wrist", latestPose[16], dt);
}

function updateTracker(name, landmark, dt) {
  const tracker = trackers[name];
  const point = mapLandmark(landmark);
  if (!point || landmark.visibility < 0.35) {
    tracker.seen = false;
    return;
  }

  if (tracker.seen && dt > 0) {
    tracker.speedX = (point.x - tracker.x) / dt;
    tracker.speedY = (point.y - tracker.y) / dt;
    tracker.speed = Math.hypot(tracker.speedX, tracker.speedY);
    tracker.prevX = tracker.x;
    tracker.prevY = tracker.y;
  }
  tracker.x = point.x;
  tracker.y = point.y;
  tracker.seen = true;
}

function updateTrackingHud() {
  const points = getPoseHudPoints();
  if (!points) {
    trackingCard.classList.remove("is-locked");
    trackingStatus.textContent = "SEARCHING";
    hidePoseHud();
    return;
  }

  trackingCard.classList.add("is-locked");
  trackingStatus.textContent = "LOCKED";

  setHudLine(poseHudLines.shoulders, points.leftShoulder, points.rightShoulder);
  setHudLine(poseHudLines.leftUpper, points.leftShoulder, points.leftElbow);
  setHudLine(poseHudLines.leftLower, points.leftElbow, points.leftWrist);
  setHudLine(poseHudLines.rightUpper, points.rightShoulder, points.rightElbow);
  setHudLine(poseHudLines.rightLower, points.rightElbow, points.rightWrist);

  for (const [name, element] of Object.entries(poseHud)) {
    setHudPoint(element, points[name]);
  }
}

function getPoseHudPoints() {
  if (!latestPose) return null;

  const indices = {
    head: 0,
    leftShoulder: 11,
    rightShoulder: 12,
    leftElbow: 13,
    rightElbow: 14,
    leftWrist: 15,
    rightWrist: 16,
  };
  const raw = {};

  for (const [name, index] of Object.entries(indices)) {
    const landmark = latestPose[index];
    if (landmark && (landmark.visibility ?? 1) >= 0.25) {
      raw[name] = {
        x: 1 - landmark.x,
        y: landmark.y,
      };
    }
  }

  const hasHeadOrShoulder = Boolean(raw.head || raw.leftShoulder || raw.rightShoulder);
  const hasArm =
    Boolean(raw.leftWrist || raw.rightWrist) &&
    Boolean(raw.leftShoulder || raw.rightShoulder || raw.leftElbow || raw.rightElbow);
  if (!hasHeadOrShoulder || !hasArm) {
    return null;
  }

  if (!raw.leftShoulder && raw.rightShoulder) {
    raw.leftShoulder = { x: raw.rightShoulder.x - 0.22, y: raw.rightShoulder.y };
  }
  if (!raw.rightShoulder && raw.leftShoulder) {
    raw.rightShoulder = { x: raw.leftShoulder.x + 0.22, y: raw.leftShoulder.y };
  }
  if (!raw.head && raw.leftShoulder && raw.rightShoulder) {
    raw.head = {
      x: (raw.leftShoulder.x + raw.rightShoulder.x) / 2,
      y: Math.min(raw.leftShoulder.y, raw.rightShoulder.y) - 0.2,
    };
  }

  for (const [name, point] of Object.entries(raw)) {
    raw[name] = {
      x: clamp(point.x, 0, 1),
      y: clamp(point.y, 0, 1),
    };
  }

  const xs = Object.values(raw).map((point) => point.x);
  const ys = Object.values(raw).map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const rangeX = Math.max(0.08, maxX - minX);
  const rangeY = Math.max(0.08, maxY - minY);

  return Object.fromEntries(
    Object.entries(raw).map(([name, point]) => [
      name,
      {
        x: 18 + ((point.x - minX) / rangeX) * 124,
        y: 14 + ((point.y - minY) / rangeY) * 92,
      },
    ]),
  );
}

function hidePoseHud() {
  Object.values(poseHud).forEach((element) => {
    element.setAttribute("opacity", "0");
  });
  Object.values(poseHudLines).forEach((element) => {
    element.setAttribute("opacity", "0");
  });
}

function setHudPoint(element, point) {
  if (!element) return;
  if (!point) {
    element.setAttribute("opacity", "0");
    return;
  }
  element.setAttribute("opacity", "1");
  element.setAttribute("cx", point.x);
  element.setAttribute("cy", point.y);
}

function setHudLine(element, from, to) {
  if (!element) return;
  if (!from || !to) {
    element.setAttribute("opacity", "0");
    return;
  }
  element.setAttribute("opacity", "1");
  element.setAttribute("x1", from.x);
  element.setAttribute("y1", from.y);
  element.setAttribute("x2", to.x);
  element.setAttribute("y2", to.y);
}

function updateDebug(now) {
  const snapshot = buildDebugSnapshot(now);
  window.__punchDebug = snapshot;

  debugSummary.textContent = snapshot.trackingState;
  debugText.textContent = [
    `camera: ${snapshot.camera.ready ? "on" : "off"} ${snapshot.camera.width}x${snapshot.camera.height}`,
    `model: ${snapshot.model.ready ? "ready" : snapshot.model.loading ? "loading" : "off"}`,
    `pose: ${snapshot.pose.found ? "found" : "missing"} / ${snapshot.pose.ageMs}ms`,
    `head:${snapshot.points.head} Lw:${snapshot.points.leftWrist} Rw:${snapshot.points.rightWrist}`,
    `shoulder L:${snapshot.points.leftShoulder} R:${snapshot.points.rightShoulder}`,
    `advice: ${snapshot.advice}`,
  ].join("\n");

  if (!isLocalDebugHost() || now - lastDebugSentAt < 500) return;
  lastDebugSentAt = now;
  fetch("/debug", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(snapshot),
    keepalive: true,
  }).catch(() => {});
}

function isLocalDebugHost() {
  return ["localhost", "127.0.0.1", "::1"].includes(location.hostname);
}

function buildDebugSnapshot(now) {
  const pointScores = {
    head: landmarkScore(0),
    leftShoulder: landmarkScore(11),
    rightShoulder: landmarkScore(12),
    leftElbow: landmarkScore(13),
    rightElbow: landmarkScore(14),
    leftWrist: landmarkScore(15),
    rightWrist: landmarkScore(16),
  };
  const locked = Boolean(getPoseHudPoints());
  const poseAgeMs = latestPose ? Math.round(now - lastPoseAt) : null;
  const advice = getDebugAdvice(pointScores, locked);

  return {
    updatedAt: new Date().toISOString(),
    trackingState: locked ? "LOCKED" : "SEARCHING",
    advice,
    camera: {
      ready: cameraReady,
      loading: cameraLoading,
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
      readyState: video.readyState,
    },
    model: {
      ready: modelReady,
      loading: modelLoading,
      error: lastModelError,
    },
    pose: {
      found: Boolean(latestPose),
      ageMs: poseAgeMs,
    },
    points: pointScores,
    wrists: {
      leftSeen: trackers.left_wrist.seen,
      leftSpeed: Math.round(trackers.left_wrist.speed),
      rightSeen: trackers.right_wrist.seen,
      rightSpeed: Math.round(trackers.right_wrist.speed),
    },
    bag: getBag(),
    roundState: round.state,
    roundMode: round.mode,
  };
}

function landmarkScore(index) {
  const landmark = latestPose?.[index];
  if (!landmark) return "none";
  const visibility = landmark.visibility ?? 1;
  return visibility.toFixed(2);
}

function getDebugAdvice(points, locked) {
  if (!cameraReady) return "press Connect Camera and allow permission";
  if (!modelReady) return "camera works; pose model is still not ready";
  if (!latestPose) return "move farther back or improve lighting until pose appears";
  if (locked) return "tracking usable; tune punch hit zone if misses continue";

  const headOk = Number(points.head) >= 0.25;
  const shoulderOk = Number(points.leftShoulder) >= 0.25 || Number(points.rightShoulder) >= 0.25;
  const wristOk = Number(points.leftWrist) >= 0.25 || Number(points.rightWrist) >= 0.25;

  if (!headOk && !shoulderOk) return "show head or shoulders in the camera";
  if (!wristOk) return "raise at least one hand so the wrist is visible";
  return "pose is partial; keep upper body and hands inside frame";
}

function detectButtonPunches(now) {
  if (!modelReady || !cameraReady) return;
  if (!["idle", "result", "playing"].includes(round.state)) return;
  if (round.state === "playing" && round.mode !== "infinite") return;
  if (now - round.lastButtonHitAt < 900) return;

  for (const tracker of Object.values(trackers)) {
    if (!tracker.seen || tracker.speed < MIN_HIT_SPEED) continue;

    const viewportPoint = trackerToViewportPoint(tracker);
    if (round.state !== "playing" && isPointInElement(viewportPoint, startButton)) {
      round.lastButtonHitAt = now;
      startRoundMode("timed");
      return;
    }

    if (isPointInElement(viewportPoint, infiniteButton)) {
      round.lastButtonHitAt = now;
      if (round.state === "playing") {
        finishRound();
      } else {
        startRoundMode("infinite");
      }
      return;
    }
  }
}

function trackerToViewportPoint(tracker) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + tracker.x,
    y: rect.top + tracker.y,
  };
}

function isPointInElement(point, element) {
  const rect = element.getBoundingClientRect();
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

function handlePointerDown(event) {
  const point = canvasPoint(event);
  const bag = getBag();
  const distance = Math.hypot(point.x - bag.x, point.y - bag.y);

  if (distance <= bag.radius * 1.25) {
    drag.active = true;
    drag.pointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    setBagFromPoint(point.x, point.y);
    statusTitle.textContent = "BAG MOVED";
    statusText.textContent = "Drag the bag to match your camera framing.";
    return;
  }

  simulateHit();
}

function handlePointerMove(event) {
  if (!drag.active || event.pointerId !== drag.pointerId) return;
  const point = canvasPoint(event);
  setBagFromPoint(point.x, point.y);
}

function handlePointerUp(event) {
  if (!drag.active || event.pointerId !== drag.pointerId) return;
  drag.active = false;
  drag.pointerId = null;
  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
}

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

function setBagFromPoint(x, y) {
  const { width, height } = size();
  const bag = getBag();
  bagAnchor.x = clamp(x, bag.radius, width - bag.radius) / width;
  bagAnchor.y = clamp(y, bag.radius * 1.15, height - bag.radius * 1.15) / height;
}

function updateRound(now) {
  if (round.state === "idle") {
    syncHud(ROUND_MS);
    return;
  }

  if (round.state === "result") {
    return;
  }

  if (round.state === "countdown") {
    const countdownElapsed = now - round.countdownStartedAt;
    const countdownRemaining = Math.max(0, COUNTDOWN_MS - countdownElapsed);
    const count = Math.max(1, Math.ceil(countdownRemaining / 1000));
    syncHud(round.mode === "infinite" ? null : ROUND_MS);
    startButton.textContent = round.mode === "timed" ? String(count) : "Start Round";
    infiniteButton.textContent = round.mode === "infinite" ? String(count) : "Infinite Mode";
    statusTitle.textContent = "COUNTDOWN";
    statusText.textContent = `Round starts in ${count}`;

    if (countdownElapsed >= COUNTDOWN_MS) {
      round.state = "playing";
      round.startedAt = now;
      startButton.disabled = round.mode === "timed";
      infiniteButton.disabled = false;
      startButton.textContent = round.mode === "timed" ? "Playing" : "Start Round";
      infiniteButton.textContent = round.mode === "infinite" ? "Stop Infinite" : "Infinite Mode";
      statusTitle.textContent = round.mode === "infinite" ? "INFINITE LIVE" : "ROUND LIVE";
      statusText.textContent =
        round.mode === "infinite"
          ? "No timer. Keep punching until you stop the mode."
          : "Punch fast for 5 seconds, then hit the yellow timing ring.";
    }
    return;
  }

  const elapsed = now - round.startedAt;
  if (round.mode === "infinite") {
    detectHits(now, elapsed);
    syncHud(null);
    return;
  }

  const remaining = Math.max(0, ROUND_MS - elapsed);

  detectHits(now, elapsed);
  syncHud(remaining);

  if (elapsed >= ROUND_MS) {
    finishRound();
  } else if (elapsed >= FINISHER_START_MS) {
    statusTitle.textContent = "TIMING FINISH";
    statusText.textContent = "Hit when the ring reaches the center of the bag.";
  }
}

function detectHits(now, elapsed) {
  const bag = getBag();
  for (const [name, tracker] of Object.entries(trackers)) {
    if (!tracker.seen) continue;
    if (now - round.lastHitAt < HIT_COOLDOWN_MS) continue;

    const distance = Math.hypot(tracker.x - bag.x, tracker.y - bag.y);
    const inBag = distance <= bag.radius * 1.08;
    const movingIntoBag =
      tracker.speed > MIN_HIT_SPEED && Math.abs(tracker.speedX) > Math.abs(tracker.speedY) * 0.55;

    if (inBag && movingIntoBag) {
      registerHit(now, elapsed, tracker, distance, name);
    }
  }
}

function registerHit(now, elapsed, tracker, distance, name) {
  const bag = getBag();
  const accuracy = 1 - Math.min(1, distance / (bag.radius * 1.08));
  const speedScore = clamp((tracker.speed - MIN_HIT_SPEED) / 980, 0, 1.6);
  const basePower = Math.round(80 + speedScore * 160 + accuracy * 70);
  const inFinisher = elapsed >= FINISHER_START_MS;
  let timingBonus = 0;
  let perfect = false;
  let isLastPunch = false;

  if (inFinisher && !round.finisherHit) {
    const timingError = Math.abs(elapsed - FINISHER_TARGET_MS);
    const timingGrade = 1 - Math.min(1, timingError / 520);
    timingBonus = Math.round(260 * timingGrade);
    perfect = timingError < 90;
    isLastPunch = true;
    round.finisherHit = {
      error: timingError,
      bonus: timingBonus,
    };
  }

  round.combo += 1;
  const comboBonus = Math.min(70, round.combo * 8);
  const power = basePower + comboBonus + timingBonus;
  isLastPunch = isLastPunch || power >= 400;
  round.score += power;
  round.bestPower = Math.max(round.bestPower, power);
  round.lastHitAt = now;
  round.hits.push({
    at: now,
    x: tracker.x,
    y: tracker.y,
    power,
    name,
    perfect,
  });
  playHitSound(isLastPunch);

  statusTitle.textContent = perfect ? "PERFECT" : inFinisher ? "FINISH" : "HIT";
  statusText.textContent = `${power} POWER${timingBonus ? ` / timing bonus ${timingBonus}` : ""}`;
}

function simulateHit() {
  if (round.state !== "playing") return;
  const now = performance.now();
  const elapsed = now - round.startedAt;
  const bag = getBag();
  registerHit(
    now,
    elapsed,
    {
      x: bag.x + (Math.random() - 0.5) * bag.radius * 0.7,
      y: bag.y + (Math.random() - 0.5) * bag.radius * 0.7,
      speed: 1050 + Math.random() * 600,
    },
    0,
    "manual",
  );
}

function finishRound() {
  round.state = "result";
  const timing =
    round.mode === "infinite"
      ? "infinite mode stopped"
      : round.finisherHit
        ? `finisher timing error ${Math.round(round.finisherHit.error)}ms`
        : "finisher punch missed";
  resultScore.textContent = String(round.score);
  resultText.textContent = `${round.hits.length} hits / best power ${round.bestPower} / ${timing}`;
  resultPanel.hidden = false;
  startButton.disabled = false;
  infiniteButton.disabled = false;
  startButton.textContent = "Start Round";
  infiniteButton.textContent = "Infinite Mode";
  statusTitle.textContent = round.mode === "infinite" ? "INFINITE STOPPED" : "ROUND OVER";
  statusText.textContent = "Check the result and try again.";
}

function syncHud(remaining) {
  timeValue.textContent = remaining === null ? "∞" : (remaining / 1000).toFixed(1);
  scoreValue.textContent = String(round.score);
  comboValue.textContent = String(round.combo);
}

function draw(now) {
  const { width, height } = size();
  ctx.clearRect(0, 0, width, height);
  drawCamera(width, height);
  drawStage(width, height, now);
  drawPose();
  drawHits(now);
}

function drawCamera(width, height) {
  if (!cameraReady || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#2a3341";
    ctx.fillRect(0, height * 0.52, width, height * 0.48);
    return;
  }

  const fit = getVideoFit();
  ctx.save();
  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, fit.x, fit.y, fit.width, fit.height);
  ctx.restore();

  ctx.fillStyle = "rgba(3, 7, 12, 0.34)";
  ctx.fillRect(0, 0, width, height);
}

function drawStage(width, height, now) {
  const bag = getBag();
  const elapsed = round.state === "playing" ? now - round.startedAt : 0;
  const inFinisher =
    round.mode === "timed" && elapsed >= FINISHER_START_MS && elapsed <= ROUND_MS;
  const timingDistance = Math.abs(elapsed - FINISHER_TARGET_MS);
  const ringRadius = inFinisher ? bag.radius + timingDistance * 0.18 : bag.radius * 1.42;
  const ringAlpha = inFinisher ? 0.9 : 0.26;

  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
  ctx.fillRect(0, height * 0.78, width, 2);

  ctx.strokeStyle = `rgba(244, 197, 66, ${ringAlpha})`;
  ctx.lineWidth = inFinisher ? 7 : 3;
  ctx.beginPath();
  ctx.arc(bag.x, bag.y, ringRadius, 0, Math.PI * 2);
  ctx.stroke();

  const swing = round.hits.length ? Math.sin((now - round.lastHitAt) / 70) * 11 : 0;
  ctx.translate(swing, 0);
  drawBag(bag);
  drawBagDragHandle(bag);
  ctx.restore();

  if (round.state === "idle") {
    drawCenterText("Ready", "Drag the bag, then press Start Round");
  } else if (round.state === "countdown") {
    const remaining = Math.max(0, COUNTDOWN_MS - (now - round.countdownStartedAt));
    drawCountdown(Math.max(1, Math.ceil(remaining / 1000)));
  } else if (round.state === "playing" && !latestPose && cameraReady) {
    drawCenterText("Searching", "Keep your head, shoulders, and hands in frame");
  }
}

function drawBag(bag) {
  const gradient = ctx.createLinearGradient(bag.x - bag.radius, bag.y, bag.x + bag.radius, bag.y);
  gradient.addColorStop(0, "#7c1d1d");
  gradient.addColorStop(0.45, "#d83b2e");
  gradient.addColorStop(1, "#5f1717");

  ctx.strokeStyle = "#d7dde6";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(bag.x - bag.radius * 0.34, bag.y - bag.radius * 1.68);
  ctx.lineTo(bag.x - bag.radius * 0.12, bag.y - bag.radius * 1.06);
  ctx.moveTo(bag.x + bag.radius * 0.34, bag.y - bag.radius * 1.68);
  ctx.lineTo(bag.x + bag.radius * 0.12, bag.y - bag.radius * 1.06);
  ctx.stroke();

  ctx.fillStyle = gradient;
  roundRect(
    bag.x - bag.radius * 0.72,
    bag.y - bag.radius * 1.08,
    bag.radius * 1.44,
    bag.radius * 2.18,
    bag.radius * 0.42,
  );
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(bag.x, bag.y, bag.radius * 0.48, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "#f4c542";
  ctx.beginPath();
  ctx.arc(bag.x, bag.y, bag.radius * 0.12, 0, Math.PI * 2);
  ctx.fill();
}

function drawBagDragHandle(bag) {
  ctx.save();
  ctx.fillStyle = "rgba(9, 12, 18, 0.78)";
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 1;
  roundRect(bag.x - 34, bag.y + bag.radius * 1.22, 68, 24, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("DRAG", bag.x, bag.y + bag.radius * 1.22 + 16);
  ctx.restore();
}

function drawCountdown(count) {
  const { width, height } = size();
  ctx.save();
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(9, 12, 18, 0.48)";
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, 86, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#f4c542";
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, 86, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 96px system-ui, sans-serif";
  ctx.fillText(String(count), width / 2, height / 2 + 34);
  ctx.restore();
}

function drawPose() {
  if (!latestPose) return;
  const lines = [
    [0, 11],
    [0, 12],
    [11, 13],
    [13, 15],
    [12, 14],
    [14, 16],
    [11, 12],
  ];

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(248, 250, 252, 0.7)";
  ctx.lineWidth = 4;

  for (const [a, b] of lines) {
    const p1 = mapLandmark(latestPose[a]);
    const p2 = mapLandmark(latestPose[b]);
    if (!p1 || !p2) continue;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  for (const tracker of Object.values(trackers)) {
    if (!tracker.seen) continue;
    const hot = tracker.speed > MIN_HIT_SPEED;
    ctx.fillStyle = hot ? "#f4c542" : "#ffffff";
    ctx.beginPath();
    ctx.arc(tracker.x, tracker.y, hot ? 13 : 9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawHits(now) {
  ctx.save();
  for (const hit of round.hits.slice(-10)) {
    const age = now - hit.at;
    const alpha = 1 - age / 620;
    if (alpha <= 0) continue;

    ctx.strokeStyle = hit.perfect
      ? `rgba(244, 197, 66, ${alpha})`
      : `rgba(255, 255, 255, ${alpha * 0.75})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(hit.x, hit.y, 22 + age * 0.11, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
    ctx.font = "800 22px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`+${hit.power}`, hit.x, hit.y - 30 - age * 0.04);
  }
  ctx.restore();
}

function drawCenterText(title, subtitle) {
  const { width, height } = size();
  ctx.save();
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
  ctx.font = "900 36px system-ui, sans-serif";
  ctx.fillText(title, width / 2, height / 2 - 12);
  ctx.fillStyle = "rgba(216, 222, 232, 0.88)";
  ctx.font = "600 16px system-ui, sans-serif";
  ctx.fillText(subtitle, width / 2, height / 2 + 24);
  ctx.restore();
}

function getBag() {
  const { width, height } = size();
  const radius = clamp(Math.min(width, height) * 0.105, 54, 92);
  return {
    x: width * bagAnchor.x,
    y: height * bagAnchor.y,
    radius,
  };
}

function getVideoFit() {
  const { width, height } = size();
  const videoWidth = video.videoWidth || 1280;
  const videoHeight = video.videoHeight || 720;
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const drawWidth = videoWidth * scale;
  const drawHeight = videoHeight * scale;
  return {
    x: (width - drawWidth) / 2,
    y: (height - drawHeight) / 2,
    width: drawWidth,
    height: drawHeight,
  };
}

function mapLandmark(landmark) {
  if (!landmark) return null;
  const { width } = size();
  const fit = getVideoFit();
  return {
    x: width - (fit.x + landmark.x * fit.width),
    y: fit.y + landmark.y * fit.height,
  };
}

function roundRect(x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

init();
