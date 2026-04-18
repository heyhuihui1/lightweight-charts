import {
	CandlestickData,
	CandlestickSeries,
	ChartOptions,
	ColorType,
	createChart,
	DeepPartial,
	HistogramData,
	HistogramSeries,
	UTCTimestamp,
} from "lightweight-charts";

type Session = "regular" | "extended";

interface StreamBar {
	type: "bar";
	time: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
	source: "historical" | "realtime";
}

interface StreamStatus {
	type: "status";
	message: string;
}

interface StreamError {
	type: "error";
	message: string;
	code?: number;
	reqId?: number;
}

interface StreamSnapshot {
	type: "snapshot";
	bars: StreamBar[];
}

type StreamMessage = StreamBar | StreamStatus | StreamError | StreamSnapshot;

const container = document.getElementById("container");
if (!container) {
	throw new Error("Missing #container");
}

const symbol = new URLSearchParams(window.location.search).get("symbol") ?? "ORCL";
const streamUrl =
	new URLSearchParams(window.location.search).get("stream") ?? "http://127.0.0.1:8787/stream";

container.style.background = "linear-gradient(180deg, #0b1120 0%, #111827 100%)";

const chartOptions = {
	autoSize: true,
	layout: {
		background: { type: ColorType.Solid, color: "#0f172a" },
		textColor: "#e2e8f0",
	},
	grid: {
		vertLines: { color: "rgba(148, 163, 184, 0.12)" },
		horzLines: { color: "rgba(148, 163, 184, 0.12)" },
	},
	rightPriceScale: {
		borderColor: "rgba(148, 163, 184, 0.25)",
		scaleMargins: { top: 0.08, bottom: 0.3 },
	},
	timeScale: {
		borderColor: "rgba(148, 163, 184, 0.25)",
		timeVisible: true,
		secondsVisible: false,
	},
} satisfies DeepPartial<ChartOptions>;

const chart = createChart(container, chartOptions);

const candleSeries = chart.addSeries(CandlestickSeries, {
	upColor: "#22c55e",
	downColor: "#ef4444",
	borderVisible: false,
	wickUpColor: "#22c55e",
	wickDownColor: "#ef4444",
});

const volumeSeries = chart.addSeries(HistogramSeries, {
	priceScaleId: "",
	priceFormat: { type: "volume" },
	lastValueVisible: false,
	priceLineVisible: false,
});

chart.priceScale("").applyOptions({
	scaleMargins: { top: 0.75, bottom: 0 },
});

const status = document.createElement("div");
status.style.position = "absolute";
status.style.top = "12px";
status.style.left = "12px";
status.style.padding = "8px 10px";
status.style.borderRadius = "10px";
status.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, monospace";
status.style.fontSize = "12px";
status.style.color = "#e2e8f0";
status.style.background = "rgba(15, 23, 42, 0.8)";
status.style.border = "1px solid rgba(148, 163, 184, 0.35)";
status.innerText = `Connecting to IB Gateway stream for ${symbol}...`;
container.appendChild(status);

const sessionTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/New_York",
	hour12: false,
	hour: "2-digit",
	minute: "2-digit",
});

function getSession(tsSeconds: number): Session {
	const parts = sessionTime.formatToParts(new Date(tsSeconds * 1000));
	const hour = Number(parts.find((x) => x.type === "hour")?.value ?? "0");
	const minute = Number(parts.find((x) => x.type === "minute")?.value ?? "0");
	const minuteOfDay = hour * 60 + minute;
	return minuteOfDay >= 9 * 60 + 30 && minuteOfDay < 16 * 60 ? "regular" : "extended";
}

function candleColor(session: Session, up: boolean): string {
	if (session === "regular") {
		return up ? "#22c55e" : "#ef4444";
	}
	return up ? "#38bdf8" : "#f59e0b";
}

const bars = new Map<number, CandlestickData>();
const volumes = new Map<number, HistogramData>();
let hasFitted = false;
let renderQueued = false;

function renderSeries(): void {
	if (renderQueued) {
		return;
	}

	renderQueued = true;
	requestAnimationFrame(() => {
		renderQueued = false;
		const candleData = [...bars.values()].sort((a, b) => Number(a.time) - Number(b.time));
		const volumeData = [...volumes.values()].sort((a, b) => Number(a.time) - Number(b.time));

		candleSeries.setData(candleData);
		volumeSeries.setData(volumeData);
		if (!hasFitted && candleData.length > 0) {
			chart.timeScale().fitContent();
			hasFitted = true;
		}
	});
}

function upsertMinuteBar(message: StreamBar): void {
	const minuteTs = (Math.floor(message.time / 60) * 60) as UTCTimestamp;
	const existing = bars.get(minuteTs);

	if (!existing) {
		const session = getSession(minuteTs);
		const up = message.close >= message.open;
		const color = candleColor(session, up);
		bars.set(minuteTs, {
			time: minuteTs,
			open: message.open,
			high: message.high,
			low: message.low,
			close: message.close,
			color,
			borderColor: color,
			wickColor: color,
		});
		volumes.set(minuteTs, {
			time: minuteTs,
			value: message.volume,
			color:
				session === "regular" ? "rgba(148, 163, 184, 0.45)" : "rgba(56, 189, 248, 0.35)",
		});
		return;
	}

	const updatedOpen = existing.open;
	const updatedHigh = Math.max(existing.high, message.high);
	const updatedLow = Math.min(existing.low, message.low);
	const updatedClose = message.close;
	const session = getSession(minuteTs);
	const up = updatedClose >= updatedOpen;
	const color = candleColor(session, up);

	bars.set(minuteTs, {
		time: minuteTs,
		open: updatedOpen,
		high: updatedHigh,
		low: updatedLow,
		close: updatedClose,
		color,
		borderColor: color,
		wickColor: color,
	});

	const existingVolume = volumes.get(minuteTs)?.value ?? 0;
	volumes.set(minuteTs, {
		time: minuteTs,
		value: existingVolume + message.volume,
		color:
			session === "regular" ? "rgba(148, 163, 184, 0.45)" : "rgba(56, 189, 248, 0.35)",
	});
}

const stream = new EventSource(streamUrl);

stream.onopen = () => {
	status.innerText = `IB stream connected | ${symbol} | includes pre/post`;
};

stream.onerror = () => {
	status.innerText = "IB stream disconnected. Check IB Gateway + bridge.";
};

stream.onmessage = (event) => {
	try {
		const message = JSON.parse(event.data) as StreamMessage;
		if (message.type === "status") {
			status.innerText = `IB: ${message.message}`;
			return;
		}
		if (message.type === "error") {
			status.innerText = `IB error: ${message.message}`;
			return;
		}
		if (message.type === "snapshot") {
			for (const bar of message.bars) {
				upsertMinuteBar(bar);
			}
			renderSeries();
			status.innerText = `${symbol} 1m (IB snapshot loaded) | bars: ${message.bars.length}`;
			return;
		}

		upsertMinuteBar(message);
		renderSeries();
		status.innerText = `${symbol} 1m (IB live, pre/post on) | $${message.close.toFixed(2)} | ${new Date(message.time * 1000).toLocaleTimeString()}`;
	} catch (error) {
		status.innerText = `Stream parse error: ${(error as Error).message}`;
	}
};

