const Busboy = require("busboy");

const USERHASH = process.env.CATBOX_USERHASH || "6d695c394f0c72a43f3123b4d";
const CATBOX_API = "https://catbox.moe/user/api.php";
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({
      headers: req.headers,
      limits: {
        fileSize: MAX_FILE_BYTES,
        files: 1
      }
    });

    const fields = {};
    let fileBuffer = null;
    let fileName = "song.mp3";
    let mimeType = "audio/mpeg";
    let fileTooLarge = false;

    busboy.on("field", (name, val) => {
      fields[name] = val;
    });

    busboy.on("file", (name, file, info) => {
      fileName = info.filename || "song.mp3";
      mimeType = info.mimeType || "audio/mpeg";
      const chunks = [];

      file.on("limit", () => {
        fileTooLarge = true;
      });

      file.on("data", (data) => {
        chunks.push(data);
      });

      file.on("end", () => {
        if (!fileTooLarge) {
          fileBuffer = Buffer.concat(chunks);
        }
      });
    });

    busboy.on("error", reject);
    busboy.on("finish", () => {
      if (fileTooLarge) {
        return reject(new Error("File exceeds 10MB limit"));
      }
      resolve({ fields, fileBuffer, fileName, mimeType });
    });

    req.pipe(busboy);
  });
}

async function postToCatbox(formData) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);

  try {
    const res = await fetch(CATBOX_API, {
      method: "POST",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "*/*"
      },
      body: formData,
      signal: controller.signal
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).send("Method Not Allowed");
  }

  try {
    const contentType = req.headers["content-type"] || "";
    let action = "upload";
    let url = "";
    let fileNameInput = "";
    let fileBuffer = null;
    let uploadFileName = "song.mp3";
    let uploadMimeType = "audio/mpeg";

    if (contentType.includes("multipart/form-data")) {
      const parsed = await parseMultipart(req);
      action = (parsed.fields.action || "upload").trim();
      url = (parsed.fields.url || "").trim();
      fileNameInput = (parsed.fields.fileName || "").trim();
      fileBuffer = parsed.fileBuffer;
      uploadFileName = parsed.fileName;
      uploadMimeType = parsed.mimeType;
    } else {
      let rawBody = "";
      for await (const chunk of req) {
        rawBody += chunk.toString("utf8");
      }
      const params = new URLSearchParams(rawBody);
      action = (params.get("action") || "delete").trim();
      url = (params.get("url") || "").trim();
      fileNameInput = (params.get("fileName") || "").trim();
    }

    if (action === "delete") {
      const targetFile = (fileNameInput || url.split("/").pop() || "").trim();
      if (!targetFile) {
        return res.status(400).send("Missing fileName");
      }

      const delForm = new FormData();
      delForm.append("reqtype", "deletefiles");
      delForm.append("userhash", USERHASH);
      delForm.append("files", targetFile);

      const catboxRes = await postToCatbox(delForm);
      const text = await catboxRes.text();
      return res.status(catboxRes.status).send(text);
    }

    if (!fileBuffer || !fileBuffer.length) {
      return res.status(400).send("No audio file received");
    }

    if (fileBuffer.length > MAX_FILE_BYTES) {
      return res.status(413).send("File must be 10MB or smaller");
    }

    const upForm = new FormData();
    upForm.append("reqtype", "fileupload");
    upForm.append("userhash", USERHASH);

    const blob = new Blob([fileBuffer], { type: uploadMimeType || "audio/mpeg" });
    upForm.append("fileToUpload", blob, uploadFileName || "song.mp3");

    const catboxRes = await postToCatbox(upForm);
    const text = (await catboxRes.text()).trim();
    return res.status(catboxRes.status).send(text);
  } catch (err) {
    const causeCode = err && err.cause && err.cause.code ? ` [${err.cause.code}]` : "";
    const causeMsg = err && err.cause && err.cause.message ? ` (${err.cause.message})` : "";
    return res.status(500).send("Relay Error: " + err.message + causeCode + causeMsg);
  }
};
