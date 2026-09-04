FROM node:22-bookworm-slim

WORKDIR /opt/industrial-virtual-plc

COPY package.json ./
COPY server.mjs hub.mjs projects.json ./
COPY src ./src
COPY fixtures ./fixtures

ENV VPLC_CONFIG_PATH=/opt/industrial-virtual-plc/fixtures/purification-station.sim.json
ENV VPLC_HOST=0.0.0.0
ENV VPLC_REST_PORT=18880
ENV VPLC_MODBUS_BIND_HOST=127.0.0.1
ENV VPLC_MODBUS_PORT=15022

EXPOSE 18880

HEALTHCHECK --interval=15s --timeout=5s --retries=12 \
  CMD node -e "fetch('http://127.0.0.1:18880/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
