# Stitchly API — production image (used by deploy/azure/compose.yaml)
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5000/api/health').then(async(r)=>{const j=await r.json();process.exit(r.ok&&j.database==='connected'?0:1)}).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
