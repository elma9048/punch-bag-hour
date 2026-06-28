const http = require("http");
const fs = require("fs");
const path = require("path");

const root = __dirname;
const port = Number(process.env.PORT || 5178);
let latestDebug = {
  updatedAt: null,
  message: "No browser telemetry received yet.",
};

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".svg": "image/svg+xml",
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, `http://localhost:${port}`).pathname);

  if (urlPath === "/debug") {
    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(latestDebug, null, 2));
      return;
    }

    if (req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 65536) {
          req.destroy();
        }
      });
      req.on("end", () => {
        try {
          latestDebug = JSON.parse(body);
          latestDebug.serverReceivedAt = new Date().toISOString();
          res.writeHead(204);
          res.end();
        } catch {
          res.writeHead(400);
          res.end("Invalid JSON");
        }
      });
      return;
    }
  }

  const requested = urlPath === "/" ? "/index.html" : urlPath;
  const filePath = path.join(root, requested);
  const relativePath = path.relative(root, filePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    res.writeHead(200, {
      "Content-Type": mime[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  });
});

server.listen(port, () => {
  console.log(`Punch Bag Hour: http://localhost:${port}`);
});
