const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const BASE_URL = "https://asia-southeast1-namthanhnienquandoi.cloudfunctions.net";
const CACHE_FILE = path.join(__dirname, "answers_cache.json");
const GEMINI_API_KEY = "HIDEE";

// Dán nội dung Đề cương tuyên truyền 75 năm vào đây nếu cần AI đối chiếu sát hơn
const DE_CUONG_TEXT = `
`;

const HEADERS = {
  "accept": "*/*",
  "accept-language": "en-US,en;q=0.9,vi;q=0.8",
  "content-type": "application/json",
  "priority": "u=1, i",
  "Referer": "https://75namthanhnienquandoi.vn/"
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadCache() {
  if (!fs.existsSync(CACHE_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveCache(cacheData) {
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheData, null, 2), "utf8");
}

function chuanHoaText(str = "") {
  return String(str)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function timIndexDapAn(phuongAnList, dapAnChuan) {
  if (!dapAnChuan || !Array.isArray(phuongAnList)) return -1;

  // 1. Khớp chính xác sau khi trim
  let idx = phuongAnList.findIndex((pa) => pa.trim() === dapAnChuan.trim());
  if (idx !== -1) return idx;

  // 2. Khớp sau khi chuẩn hóa dấu ngoặc kép/đơn và khoảng trắng
  const targetNorm = chuanHoaText(dapAnChuan);
  idx = phuongAnList.findIndex((pa) => chuanHoaText(pa) === targetNorm);
  if (idx !== -1) return idx;

  // 3. Khớp gần đúng nếu chuỗi bị thiếu/thừa dấu câu nhỏ
  idx = phuongAnList.findIndex((pa) => {
    const paNorm = chuanHoaText(pa);
    return paNorm.includes(targetNorm) || targetNorm.includes(paNorm);
  });

  return idx;
}

async function postApi(endpoint, dataPayload) {
  const res = await fetch(`${BASE_URL}/${endpoint}`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ data: dataPayload })
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} khi gọi ${endpoint}`);
  }

  return res.json();
}

// Lấy kết quả từ API `ketQua` và cập nhật/sửa đáp án đúng vào answers_cache.json
async function capNhatCacheTuKetQua(roundId, phien) {
  const res = await postApi("ketQua", {
    roundId,
    phien
  });

  const chiTietCau = res?.result?.cau;
  if (!Array.isArray(chiTietCau) || chiTietCau.length === 0) {
    throw new Error(`Không lấy được chi tiết kết quả: ${JSON.stringify(res)}`);
  }

  const allCache = loadCache();
  if (!allCache[roundId]) allCache[roundId] = {};
  const cacheRound = allCache[roundId];

  let soCauCapNhat = 0;

  for (const item of chiTietCau) {
    if (
      typeof item.cauHoi === "string" &&
      Array.isArray(item.phuongAn) &&
      typeof item.dung === "number" &&
      item.phuongAn[item.dung] !== undefined
    ) {
      const dapAnDungText = item.phuongAn[item.dung];
      if (cacheRound[item.cauHoi] !== dapAnDungText) {
        cacheRound[item.cauHoi] = dapAnDungText;
        soCauCapNhat++;
      }
    }
  }

  saveCache(allCache);
  console.log(
    `-> Đã đồng bộ kết quả (${res?.result?.soDung || 0}/${chiTietCau.length} câu đúng, điểm: ${res?.result?.diemTN ?? "?"}). Cập nhật/sửa ${soCauCapNhat} câu vào cache.`
  );
  return res.result;
}

// Hỏi AI cho danh sách câu hỏi chưa có hoặc không khớp cache
async function hoiAIGiaiCauHoi(danhSachCauCanHoi) {
  if (danhSachCauCanHoi.length === 0) return {};
  if (!GEMINI_API_KEY || GEMINI_API_KEY === "DIEN_API_KEY_CUA_BAN_VAO_DAY") {
    throw new Error("Bạn chưa điền GEMINI_API_KEY trong file auto_thi.js");
  }

  const promptPayload = danhSachCauCanHoi.map((item) => ({
    cauHoi: item.cauHoi,
    phuongAn: item.phuongAn
  }));

  const prompt = `
Bạn là chuyên gia lịch sử Quân đội nhân dân Việt Nam và công tác Đoàn - Thanh niên Quân đội.
Hãy chọn ĐÚNG NGUYÊN VĂN chuỗi đáp án đúng nhất từ mảng "phuongAn" cho từng câu hỏi dưới đây.

${DE_CUONG_TEXT.trim() ? `=== TÀI LIỆU ĐỀ CƯƠNG THAM KHẢO ===\n${DE_CUONG_TEXT.trim()}\n==============================\n` : ""}

Yêu cầu đầu ra:
Trả về DUY NHẤT một mảng JSON gồm các object theo đúng thứ tự:
[
  { "cauHoi": "...", "dapAnDung": "..." }
]
Trong đó "dapAnDung" PHẢI khớp chính xác từng ký tự với một phần tử trong "phuongAn" của câu hỏi đó. Không giải thích thêm.

Danh sách câu hỏi:
${JSON.stringify(promptPayload, null, 2)}
`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json"
        }
      })
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Lỗi Gemini API (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Gemini không trả về nội dung hợp lệ");
  }

  const parsed = JSON.parse(rawText);
  const ketQuaMap = {};

  for (const item of parsed) {
    if (item.cauHoi && item.dapAnDung) {
      ketQuaMap[item.cauHoi] = item.dapAnDung;
    }
  }

  return ketQuaMap;
}

async function lamBaiChoMotNguoi({ cccd, ngaySinh, roundId = "tuan_3", duDoan = 15000, lamLai = false }) {
  console.log(`\n========================================`);
  console.log(`[1] Đăng nhập CCCD: ${cccd} | Vòng: ${roundId}`);

  const loginRes = await postApi("vaoThi", {
    cccd,
    ngaySinh,
    cheDo: "dangNhap"
  });

  const phien = loginRes?.result?.phien;
  const hoSo = loginRes?.result?.hoSo;
  if (!phien) {
    throw new Error(`Đăng nhập thất bại: ${JSON.stringify(loginRes)}`);
  }

  console.log(`-> Thí sinh: ${hoSo?.hoTen || "Không rõ"} | Đơn vị: ${hoSo?.donViCapDuoi || ""}`);

  console.log(`[2] Lấy đề thi...`);
  const examRes = await postApi("phienThi", {
    roundId,
    batDau: true,
    lamLai,
    maThietBi: crypto.randomUUID(),
    phien
  });

  const cauHoiList = examRes?.result?.cau;
  if (!Array.isArray(cauHoiList) || cauHoiList.length === 0) {
    throw new Error(`Không lấy được danh sách câu hỏi: ${JSON.stringify(examRes)}`);
  }

  const allCache = loadCache();
  if (!allCache[roundId]) allCache[roundId] = {};
  const cacheRound = allCache[roundId];

  // Tìm các câu chưa có trong cache hoặc không tìm thấy phương án khớp trong đề hiện tại
  const cauCanHoiAI = cauHoiList.filter((c) => {
    const cachedAns = cacheRound[c.cauHoi];
    if (!cachedAns) return true;
    return timIndexDapAn(c.phuongAn, cachedAns) === -1;
  });

  console.log(
    `[3] Tổng ${cauHoiList.length} câu | Khớp cache: ${cauHoiList.length - cauCanHoiAI.length} | Cần hỏi AI: ${cauCanHoiAI.length}`
  );

  const aiMap = await hoiAIGiaiCauHoi(cauCanHoiAI);

  for (const cau of cauCanHoiAI) {
    if (aiMap[cau.cauHoi]) {
      cacheRound[cau.cauHoi] = aiMap[cau.cauHoi];
    }
  }
  saveCache(allCache);

  const traLoi = cauHoiList.map((cau) => {
    const dapAnChuan = cacheRound[cau.cauHoi];
    let idx = timIndexDapAn(cau.phuongAn, dapAnChuan);
    if (idx === -1) {
      console.warn(`⚠️ Không tìm thấy đáp án khớp cho: "${cau.cauHoi.slice(0, 60)}..." -> chọn tạm 0`);
      idx = 0;
    }
    return idx;
  });

  console.log(`-> Mảng trả lời (${traLoi.length} câu): [${traLoi.join(", ")}]`);

  console.log(`[4] Đang đợi 15 giây trước khi nộp bài...`);
  await sleep(15000);

  console.log(`[5] Đang nộp bài...`);
  const submitRes = await postApi("nopPhan", {
    roundId,
    traLoi,
    duDoan,
    phien
  });
  console.log(`-> Phản hồi nộp bài:`, JSON.stringify(submitRes));

  console.log(`[6] Đang lấy kết quả chi tiết và cập nhật cache...`);
  await sleep(1500);
  return capNhatCacheTuKetQua(roundId, phien);
}

async function main() {
  // Nếu chỉ muốn nạp đáp án từ một `phien` đã có kết quả, mở comment 2 dòng dưới:
  // await capNhatCacheTuKetQua("tuan_3", "ebdfbbeb7e3f201642fdb17b28ed3c9a.1796630082163.LBXU9S4DZEHE-i0H4FjmuIXSooZdLcmiuVT-Z09DNJM");
  // return;

  const accountsPath = path.join(__dirname, "accounts.json");
  const danhSachThiSinh = JSON.parse(fs.readFileSync(accountsPath, "utf8"));

  for (let i = 0; i < danhSachThiSinh.length; i++) {
    try {
      await lamBaiChoMotNguoi(danhSachThiSinh[i]);
    } catch (err) {
      console.error(`❌ Lỗi ở thí sinh thứ ${i + 1}:`, err.message);
    }

    if (i < danhSachThiSinh.length - 1) {
      console.log(`Đang nghỉ 3 giây trước khi sang thí sinh tiếp theo...`);
      await sleep(3000);
    }
  }
}

main();