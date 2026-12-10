
const Busboy = require("busboy");

// ======================================
// CATBOX CONFIGURATION
// ======================================

const USERHASH = "6d695c394f0c72a43f3123b4d";

const CATBOX_API = "https://catbox.moe/user/api.php";

const MAX_FILE_BYTES = 3 * 1024 * 1024;
const FETCH_TIMEOUT = 60000;

// ======================================
// VERCEL CONFIGURATION
// ======================================

module.exports.config = {
  api: {
    bodyParser: false
  }
};

function send(res, status, data) {
  return res.status(status).json(data);
}

// ======================================
// MULTIPART PARSER
// ======================================

function parseMultipart(req) {
  return new Promise((resolve, reject) => {

    let parser;

    try {
      parser = Busboy({
        headers: req.headers,
        limits: {
          fileSize: MAX_FILE_BYTES,
          files: 1,
          fields: 10,
          parts: 12
        }
      });
    } catch (err) {
      return reject(err);
    }

    const fields = {};
    const chunks = [];

    let fileName = "song.mp3";
    let mimeType = "audio/mpeg";
    let fileFound = false;
    let fileTooLarge = false;
    let fileSize = 0;
    let finished = false;

    function fail(err) {
      if (finished) return;
      finished = true;
      reject(err);
    }

    parser.on("field", (name, value) => {
      fields[name] = value;
    });

    parser.on("file", (name, stream, info) => {

      if (name !== "fileToUpload" || fileFound) {
        stream.resume();
        return;
      }

      fileFound = true;

      fileName = info.filename || "song.mp3";
      mimeType = info.mimeType || "audio/mpeg";

      stream.on("limit", () => {
        fileTooLarge = true;
      });

      stream.on("data", chunk => {
        fileSize += chunk.length;
        chunks.push(chunk);
      });

      stream.on("error", fail);
    });

    parser.on("error", fail);

    parser.on("finish", () => {

      if (finished) return;
      finished = true;

      if (fileTooLarge) {
        return reject(
          new Error("File exceeds 3MB limit")
        );
      }

      resolve({
        fields,
        fileBuffer: fileFound
          ? Buffer.concat(chunks)
          : null,
        fileName,
        mimeType,
        fileSize
      });
    });

    req.on("aborted", () => {
      fail(new Error("Client disconnected"));
    });

    req.pipe(parser);
  });
}

// ======================================
// CATBOX FETCH
// ======================================

async function postToCatbox(formData) {

  const controller = new AbortController();

  const timer = setTimeout(() => {
    controller.abort();
  }, FETCH_TIMEOUT);

  try {

    const response = await fetch(CATBOX_API, {
      method: "POST",

      headers: {
        "User-Agent": "CatboxVercelProxy/1.0",
        "Accept": "*/*"
      },

      body: formData,
      signal: controller.signal
    });

    return response;

  } catch (err) {

    const cause = err.cause || {};

    const error = new Error(
      controller.signal.aborted
        ? "Catbox connection timeout"
        : "Catbox fetch failed: " + err.message
    );

    error.code =
      cause.code || err.code || "FETCH_ERROR";

    error.causeMessage =
      cause.message || null;

    throw error;

  } finally {
    clearTimeout(timer);
  }
}

// ======================================
// MAIN API
// ======================================

module.exports = async (req, res) => {

  res.setHeader(
    "Access-Control-Allow-Origin",
    "*"
  );

  res.setHeader(
    "Access-Control-Allow-Methods",
    "POST, OPTIONS, GET"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );

  res.setHeader("Cache-Control", "no-store");

  // OPTIONS
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  // STATUS
  if (req.method === "GET") {
    return send(res, 200, {
      success: true,
      service: "Catbox Vercel Proxy",
      status: "online"
    });
  }

  if (req.method !== "POST") {
    return send(res, 405, {
      success: false,
      error: "Method Not Allowed"
    });
  }

  try {

    const contentType =
      req.headers["content-type"] || "";

    let action = "upload";
    let fileBuffer = null;
    let fileName = "";
    let mimeType = "";
    let url = "";
    let fileNameInput = "";

    // ==================================
    // READ REQUEST
    // ==================================

    if (contentType.includes("multipart/form-data")) {

      const parsed = await parseMultipart(req);

      action =
        (parsed.fields.action || "upload").trim();

      url =
        (parsed.fields.url || "").trim();

      fileNameInput =
        (parsed.fields.fileName || "").trim();

      fileBuffer = parsed.fileBuffer;
      fileName = parsed.fileName;
      mimeType = parsed.mimeType;

    } else if (
      contentType.includes(
        "application/x-www-form-urlencoded"
      )
    ) {

      let body = "";

      for await (const chunk of req) {

        body += chunk.toString("utf8");

        if (body.length > 10000) {
          return send(res, 413, {
            success: false,
            error: "Request too large"
          });
        }
      }

      const params = new URLSearchParams(body);

      action =
        (params.get("action") || "delete").trim();

      url =
        (params.get("url") || "").trim();

      fileNameInput =
        (params.get("fileName") || "").trim();

    } else {

      return send(res, 415, {
        success: false,
        error: "Unsupported Content-Type"
      });
    }

    // ==================================
    // DELETE FILE
    // ==================================

    if (action === "delete") {

      const targetFile =
        fileNameInput ||
        url.split("/").pop() ||
        "";

      if (
        !targetFile ||
        !/^[a-zA-Z0-9_-]+$/.test(targetFile)
      ) {
        return send(res, 400, {
          success: false,
          error: "Invalid Catbox file name"
        });
      }

      const delForm = new FormData();

      delForm.append("reqtype", "deletefiles");
      delForm.append("userhash", USERHASH);
      delForm.append("files", targetFile);

      const catboxRes =
        await postToCatbox(delForm);

      const responseText =
        (await catboxRes.text()).trim();

      if (!catboxRes.ok) {
        return send(res, 502, {
          success: false,
          error: "Catbox delete failed",
          response: responseText
        });
      }

      return send(res, 200, {
        success: true,
        action: "delete",
        response: responseText
      });
    }

    // ==================================
    // UPLOAD FILE
    // ==================================

    if (action !== "upload") {
      return send(res, 400, {
        success: false,
        error: "Unknown action"
      });
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      return send(res, 400, {
        success: false,
        error: "No audio file received"
      });
    }

    if (fileBuffer.length > MAX_FILE_BYTES) {
      return send(res, 413, {
        success: false,
        error: "File must be 3MB or smaller"
      });
    }

    const validAudio =
      mimeType.startsWith("audio/") ||
      /\.(mp3|m4a|aac|ogg|wav|flac|opus)$/i.test(fileName);

    if (!validAudio) {
      return send(res, 415, {
        success: false,
        error: "Audio files only"
      });
    }

    // ==================================
    // BUILD CATBOX FORM
    // ==================================

    const uploadForm = new FormData();

    uploadForm.append("reqtype", "fileupload");
    uploadForm.append("userhash", USERHASH);

    const blob = new Blob(
      [fileBuffer],
      {
        type: mimeType || "audio/mpeg"
      }
    );

    uploadForm.append(
      "fileToUpload",
      blob,
      fileName || "song.mp3"
    );

    // ==================================
    // SEND TO CATBOX
    // ==================================

    const catboxRes =
      await postToCatbox(uploadForm);

    const responseText =
      (await catboxRes.text()).trim();

    if (!catboxRes.ok) {
      return send(res, 502, {
        success: false,
        error: "Catbox rejected upload",
        status: catboxRes.status,
        response: responseText
      });
    }

    // ==================================
    // VALIDATE URL
    // ==================================

    let finalUrl;

    try {

      const parsedUrl = new URL(responseText);

      if (
        parsedUrl.protocol !== "https:" ||
        parsedUrl.hostname !== "files.catbox.moe"
      ) {
        throw new Error("Invalid URL");
      }

      finalUrl = parsedUrl.href;

    } catch {

      return send(res, 502, {
        success: false,
        error: "Invalid Catbox response",
        response: responseText
      });
    }

    // ==================================
    // SUCCESS
    // ==================================

    return send(res, 200, {
      success: true,
      action: "upload",
      url: finalUrl,
      fileName: fileName,
      size: fileBuffer.length
    });

  } catch (err) {

    console.error("CATBOX ERROR:", err);

    return send(res, 500, {
      success: false,
      error: err.message,
      code: err.code || null,
      cause: err.causeMessage || null
    });
  }
};
