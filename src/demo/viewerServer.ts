/**
 * Serves the demo's browser view (viewer/index.html) and streams demo events to it
 * with Server-Sent Events. Demo-only: the production app never starts this.
 */
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import express from "express";
import { demoBus } from "../log/events.js";

export function startViewer(port: number): Promise<Server> {
  const html = readFileSync(new URL("./viewer/index.html", import.meta.url), "utf8");
  const app = express();
  const clients = new Set<express.Response>();

  app.get("/", (_req, res) => {
    res.type("html").send(html);
  });

  app.get("/events", (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("retry: 1000\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
  });

  const send = (event: string) => (data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(payload);
  };
  for (const event of ["log", "whatsapp", "timer", "summary", "phase"]) demoBus.on(event, send(event));

  return new Promise((resolve) => {
    const server = app.listen(port, () => resolve(server));
  });
}
