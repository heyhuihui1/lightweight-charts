# IB ORCL Demo

This example shows how to use `lightweight-charts` with Interactive Brokers Gateway real-time data.

It includes:

- a Vite frontend that renders 1-minute candles and volume
- an SSE bridge that connects to IB Gateway or TWS
- pre-market and after-hours data support

## Run

```bash
cd examples/ib-orcl-demo
npm install
```

Start the bridge:

```bash
IB_PORT=7496 npm run bridge
```

Start the frontend:

```bash
npm run dev
```

Open:

```text
http://127.0.0.1:5173/
```

## Optional env vars

```bash
IB_HOST=127.0.0.1
IB_PORT=7496
IB_CLIENT_ID=7788
IB_STREAM_PORT=8787
IB_SYMBOL=ORCL
IB_EXCHANGE=SMART
IB_PRIMARY_EXCH=NYSE
IB_CURRENCY=USD
```

You can also override the frontend symbol label or stream URL from the browser:

```text
http://127.0.0.1:5173/?symbol=ORCL&stream=http://127.0.0.1:8787/stream
```
