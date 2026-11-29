const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_CSKH = "@cskhzeuss";

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// Lưu trạng thái lịch sử theo từng bàn trên RAM
const rooms = new Map();

function normalizeKey(ban) {
  return String(ban || "ban-01")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
}

function cleanSeq(history) {
  if (!Array.isArray(history)) return [];
  return history.map((x) => String(x).trim()).filter(Boolean);
}

function parseCsvParam(val) {
  if (typeof val !== "string" || !val.trim()) return null;
  const arr = val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return arr.length > 0 ? arr : null;
}

/**
 * Nhận diện dạng cầu từ chuỗi lịch sử
 */
function detectBridgePattern(seq) {
  if (!seq || seq.length === 0) return "Chưa có dữ liệu";
  if (seq.length === 1) return `Khởi đầu (${seq[0]})`;

  const n = seq.length;

  let streak = 1;
  for (let i = n - 1; i > 0; i--) {
    if (seq[i] === seq[i - 1]) streak++;
    else break;
  }
  if (streak >= 3) {
    return `Cầu bệt ${seq[n - 1]} (${streak} phiên)`;
  }

  let altCount = 1;
  for (let i = n - 1; i > 0; i--) {
    if (seq[i] !== seq[i - 1]) altCount++;
    else break;
  }
  if (altCount >= 4) {
    return `Cầu 1-1 (${altCount} nhịp)`;
  }

  if (n >= 4) {
    const a = seq[n - 4];
    const b = seq[n - 3];
    const c = seq[n - 2];
    const d = seq[n - 1];
    if (a === b && c === d && a !== c) {
      return `Cầu 2-2 (${a}${b}-${c}${d})`;
    }
  }

  return `Cầu nhảy / Đảo nhịp (${streak} liên tiếp)`;
}

/**
 * Thuật toán dự đoán lai:
 * 1. Weighted Frequency + Exponential Decay (0.92)
 * 2. Markov Chain bậc 2 (fallback bậc 1)
 * 3. Streak Damping
 */
function runPredictionAlgorithm(history, candidates = null) {
  const seq = cleanSeq(history);
  if (seq.length === 0) {
    throw new Error("Lịch sử 'history' phải có ít nhất 1 giá trị hợp lệ.");
  }

  const poolSet = new Set(
    Array.isArray(candidates) && candidates.length > 0
      ? candidates.map((c) => String(c).trim()).filter(Boolean)
      : seq
  );
  const pool = Array.from(poolSet);

  const scores = Object.fromEntries(pool.map((item) => [item, 0]));
  const decay = 0.92;
  const n = seq.length;

  for (let i = 0; i < n; i++) {
    const item = seq[i];
    if (poolSet.has(item)) {
      scores[item] += Math.pow(decay, n - 1 - i);
    }
  }

  if (n >= 3) {
    const p2 = seq[n - 2];
    const p1 = seq[n - 1];
    let hits = 0;

    for (let i = 0; i <= n - 3; i++) {
      if (seq[i] === p2 && seq[i + 1] === p1) {
        const nextVal = seq[i + 2];
        if (poolSet.has(nextVal)) {
          scores[nextVal] += 2.2 * Math.pow(decay, n - 3 - i);
          hits++;
        }
      }
    }

    if (hits === 0) {
      for (let i = 0; i <= n - 2; i++) {
        if (seq[i] === p1) {
          const nextVal = seq[i + 1];
          if (poolSet.has(nextVal)) {
            scores[nextVal] += 1.2 * Math.pow(decay, n - 2 - i);
          }
        }
      }
    }
  } else if (n === 2) {
    const p1 = seq[n - 1];
    for (let i = 0; i <= n - 2; i++) {
      if (seq[i] === p1) {
        const nextVal = seq[i + 1];
        if (poolSet.has(nextVal)) {
          scores[nextVal] += 1.2;
        }
      }
    }
  }

  let streak = 1;
  for (let i = n - 1; i > 0; i--) {
    if (seq[i] === seq[i - 1]) streak++;
    else break;
  }

  const lastItem = seq[n - 1];
  if (streak >= 3 && poolSet.has(lastItem)) {
    const penalty = Math.max(0.45, 1 - (streak - 2) * 0.15);
    scores[lastItem] *= penalty;
  }

  let totalScore = 0;
  for (const item of pool) {
    scores[item] = Math.max(0.05, scores[item]);
    totalScore += scores[item];
  }

  const ranking = pool
    .map((value) => ({
      value,
      score: Number(scores[value].toFixed(4)),
      probability: Number(((scores[value] / totalScore) * 100).toFixed(2))
    }))
    .sort((a, b) => b.probability - a.probability);

  const top = ranking[0];
  const second = ranking[1] || null;
  const confidenceGap = second
    ? Number((top.probability - second.probability).toFixed(2))
    : top.probability;

  return {
    prediction: top.value,
    confidence: top.probability,
    confidenceGap,
    streak: { value: lastItem, length: streak },
    ranking
  };
}

/**
 * Tạo payload JSON chuẩn
 */
function buildZeussPayload({ cskh, ban, phien, history, candidates }) {
  const seq = cleanSeq(history);
  const algo = runPredictionAlgorithm(seq, candidates);
  const cau = detectBridgePattern(seq);

  const tiLe = {};
  for (const item of algo.ranking) {
    tiLe[item.value] = item.probability;
  }
  tiLe.do_tin_cay = algo.confidence;
  tiLe.chenh_lech = algo.confidenceGap;

  return {
    success: true,
    cskh: cskh || DEFAULT_CSKH,
    ban: ban || "Bàn 01",
    phien: phien ?? `#${seq.length + 1}`,
    cau,
    lich_su: seq,
    du_doan: algo.prediction,
    ti_le: tiLe,
    timestamp: new Date().toISOString()
  };
}

// Mở link gốc GET / trả thẳng JSON dự đoán (hỗ trợ cả query ?ban=...&phien=...&history=T,X,T)
app.get("/", (req, res) => {
  try {
    const { ban, phien, cskh, history, candidates } = req.query || {};
    const parsedHistory = parseCsvParam(history) || [
      "T",
      "X",
      "T",
      "T",
      "T",
      "X",
      "T",
      "X",
      "T"
    ];
    const parsedCandidates = parseCsvParam(candidates) || ["T", "X"];

    const payload = buildZeussPayload({
      cskh: cskh || DEFAULT_CSKH,
      ban: ban || "Bàn 01",
      phien: phien || null,
      history: parsedHistory,
      candidates: parsedCandidates
    });

    res.json({
      ...payload,
      status: "ok",
      service: "zeuss-algo-server",
      activeRooms: rooms.size
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      cskh: DEFAULT_CSKH,
      error: err.message
    });
  }
});

// Dự đoán trực tiếp bằng POST
app.post("/api/zeuss", (req, res) => {
  try {
    const { cskh, ban, phien, history, candidates } = req.body || {};
    res.json(buildZeussPayload({ cskh, ban, phien, history, candidates }));
  } catch (err) {
    res.status(400).json({
      success: false,
      cskh: DEFAULT_CSKH,
      error: err.message
    });
  }
});

// Dự đoán chi tiết ranking & score
app.post("/api/predict", (req, res) => {
  try {
    const { history, candidates } = req.body || {};
    const seq = cleanSeq(history);
    const data = runPredictionAlgorithm(seq, candidates);
    res.json({
      success: true,
      inputLength: seq.length,
      cau: detectBridgePattern(seq),
      data
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Nạp lịch sử bàn
app.post("/api/room/set", (req, res) => {
  try {
    const {
      cskh = DEFAULT_CSKH,
      ban = "Bàn 01",
      phien = null,
      history,
      candidates = null
    } = req.body || {};

    const seq = cleanSeq(history);
    if (seq.length === 0) {
      throw new Error("Cần truyền 'history' hợp lệ.");
    }

    const key = normalizeKey(ban);
    rooms.set(key, {
      cskh,
      ban,
      phien: phien ?? seq.length + 1,
      history: seq,
      candidates,
      updatedAt: new Date().toISOString()
    });

    res.json(
      buildZeussPayload({
        cskh,
        ban,
        phien: phien ?? `#${seq.length + 1}`,
        history: seq,
        candidates
      })
    );
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Push thêm 1 kết quả mới vào bàn
app.post("/api/room/push", (req, res) => {
  try {
    const { ban = "Bàn 01", result, phien = null, cskh = DEFAULT_CSKH } =
      req.body || {};
    const val = String(result || "").trim();
    if (!val) {
      throw new Error("Thiếu giá trị 'result' để thêm vào lịch sử.");
    }

    const key = normalizeKey(ban);
    const current = rooms.get(key) || {
      cskh,
      ban,
      phien: 1,
      history: [],
      candidates: null
    };

    current.history.push(val);
    const nextPhienNumber =
      typeof current.phien === "number"
        ? current.phien + 1
        : current.history.length + 1;
    current.phien = phien ?? nextPhienNumber;
    current.cskh = cskh || current.cskh || DEFAULT_CSKH;
    current.updatedAt = new Date().toISOString();
    rooms.set(key, current);

    res.json(
      buildZeussPayload({
        cskh: current.cskh,
        ban: current.ban,
        phien: `#${current.phien}`,
        history: current.history,
        candidates: current.candidates
      })
    );
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Xem trạng thái bàn theo tên
app.get("/api/room/:ban", (req, res) => {
  try {
    const key = normalizeKey(req.params.ban);
    const room = rooms.get(key);
    if (!room || room.history.length === 0) {
      return res.status(404).json({
        success: false,
        cskh: DEFAULT_CSKH,
        error: "Bàn chưa có lịch sử dữ liệu."
      });
    }

    res.json(
      buildZeussPayload({
        cskh: room.cskh,
        ban: room.ban,
        phien: `#${room.phien}`,
        history: room.history,
        candidates: room.candidates
      })
    );
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Danh sách bàn đang hoạt động
app.get("/api/rooms", (req, res) => {
  const list = Array.from(rooms.values()).map((r) => ({
    ban: r.ban,
    phien: r.phien,
    length: r.history.length,
    updatedAt: r.updatedAt
  }));
  res.json({ success: true, total: list.length, rooms: list });
});

app.listen(PORT, () => {
  console.log(`Zeuss Algorithm Server running on port ${PORT}`);
});
