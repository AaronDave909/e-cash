# Built with context ./services so the image can copy shared/ without parent-path COPY.
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app/services/auth-service
COPY auth-service/package.json auth-service/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY shared /app/services/shared
COPY auth-service/index.js ./
USER node
EXPOSE 8005
CMD ["node", "index.js"]
