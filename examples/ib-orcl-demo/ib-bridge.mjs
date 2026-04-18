import http from "node:http";
import process from "node:process";
import IB from "ib";

const IB_HOST = process.env.IB_HOST ?? "127.0.0.1";
const IB_PORT = Number(process.env.IB_PORT ?? "7496");
const IB_CLIENT_ID = Number(process.env.IB_CLIENT_ID ?? "7788");
const IB_STREAM_PORT = Number(process.env.IB_STREAM_PORT ?? "8787");
const SYMBOL = process.env.IB_SYMBOL ?? "ORCL";
const EXCHANGE = process.env.IB_EXCHANGE ?? "SMART";
const CURRENCY = process.env.IB_CURRENCY ?? "USD";
const PRIMARY_EXCH = process.env.IB_PRIMARY_EXCH ?? "NYSE";

const HIST_REQ_ID = 9001;
const REALTIME_REQ_ID = 9002;

const clients = new Set();
const barCache = new Map();

function send(payload) {
	const line = `data: ${JSON.stringify(payload)}\n\n`;
	for (const client of clients) {
		client.write(line);
	}
}

function sendStatus(message) {
	send({ type: "status", message });
}

function sendError(message, code, reqId) {
	send({ type: "error", message, code, reqId });
}

function cacheAndSendBar(payload) {
	const key = Number(payload.time);
	const existing = barCache.get(key);
	if (existing) {
		barCache.set(key, {
			...existing,
			high: Math.max(existing.high, payload.high),
			low: Math.min(existing.low, payload.low),
			close: payload.close,
			volume: Number(existing.volume ?? 0) + Number(payload.volume ?? 0),
		});
		send(barCache.get(key));
		return;
	}
	barCache.set(key, payload);
	send(payload);
}

function parseBarTime(raw) {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return raw;
	}
	if (typeof raw === "string") {
		const epoch = Number(raw);
		if (Number.isFinite(epoch)) {
			return epoch;
		}
		const match = raw.match(/^(\d{4})(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
		if (match) {
			const [, y, mo, d, h, mi, s] = match;
			return Math.floor(
				Date.UTC(
					Number(y),
					Number(mo) - 1,
					Number(d),
					Number(h),
					Number(mi),
					Number(s),
				) / 1000,
			);
		}
	}
	return null;
}

const sseServer = http.createServer((req, res) => {
	if (req.url === "/health") {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ ok: true }));
		return;
	}

	if (req.url !== "/stream") {
		res.writeHead(404, { "Content-Type": "text/plain" });
		res.end("Not found");
		return;
	}

	res.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
		"Access-Control-Allow-Origin": "*",
	});
	res.write("\n");
	clients.add(res);
	res.write(`data: ${JSON.stringify({ type: "status", message: "SSE client connected" })}\n\n`);
	if (barCache.size > 0) {
		const snapshotBars = [...barCache.values()].sort((a, b) => Number(a.time) - Number(b.time));
		res.write(`data: ${JSON.stringify({ type: "snapshot", bars: snapshotBars })}\n\n`);
	}

	req.on("close", () => {
		clients.delete(res);
	});
});

sseServer.listen(IB_STREAM_PORT, "127.0.0.1", () => {
	console.log(`[ib-bridge] SSE listening on http://127.0.0.1:${IB_STREAM_PORT}/stream`);
});

const contract = {
	conId: 0,
	symbol: SYMBOL,
	secType: "STK",
	expiry: "",
	strike: 0,
	right: "",
	multiplier: "",
	exchange: EXCHANGE,
	currency: CURRENCY,
	primaryExch: PRIMARY_EXCH,
	localSymbol: "",
	tradingClass: "",
	includeExpired: false,
};

const ib = new IB({
	host: IB_HOST,
	port: IB_PORT,
	clientId: IB_CLIENT_ID,
});

ib.on("connected", () => {
	const line = `[ib-bridge] Connected to IB Gateway at ${IB_HOST}:${IB_PORT} (clientId=${IB_CLIENT_ID})`;
	console.log(line);
	sendStatus(line);
	ib.reqMarketDataType(1);

	ib.reqHistoricalData(
		HIST_REQ_ID,
		contract,
		"",
		"1 D",
		"1 min",
		"TRADES",
		0,
		2,
		false,
	);

	try {
		ib.reqRealTimeBars(REALTIME_REQ_ID, contract, 5, "TRADES", false);
		sendStatus(`Requested ${SYMBOL} historical + realtime bars (outsideRTH enabled)`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[ib-bridge] reqRealTimeBars failed: ${message}`);
		sendError(`reqRealTimeBars failed: ${message}`);
	}
});

ib.on("historicalData", (reqId, date, open, high, low, close, volume) => {
	if (reqId !== HIST_REQ_ID) {
		return;
	}

	if (typeof date === "string" && date.startsWith("finished")) {
		sendStatus(`Historical done: ${date}`);
		return;
	}

	const time = parseBarTime(date);
	if (time == null) {
		return;
	}

	cacheAndSendBar({
		type: "bar",
		source: "historical",
		time,
		open: Number(open),
		high: Number(high),
		low: Number(low),
		close: Number(close),
		volume: Number(volume ?? 0),
	});
});

ib.on("realtimeBar", (reqId, time, open, high, low, close, volume) => {
	if (reqId !== REALTIME_REQ_ID) {
		return;
	}
	cacheAndSendBar({
		type: "bar",
		source: "realtime",
		time: Number(time),
		open: Number(open),
		high: Number(high),
		low: Number(low),
		close: Number(close),
		volume: Number(volume ?? 0),
	});
});

ib.on("error", (error, details) => {
	const message =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: JSON.stringify(error);
	const code = details?.code;
	const reqId = details?.id;
	console.error(`[ib-bridge] error code=${code} reqId=${reqId} msg=${message}`);
	sendError(message, code, reqId);
});

ib.on("disconnected", () => {
	sendStatus("Disconnected from IB Gateway");
});

process.on("SIGINT", () => {
	try {
		ib.cancelRealTimeBars(REALTIME_REQ_ID);
		ib.cancelHistoricalData(HIST_REQ_ID);
		ib.disconnect();
	} catch {}
	sseServer.close(() => {
		process.exit(0);
	});
});

ib.connect();

