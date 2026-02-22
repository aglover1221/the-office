FROM node:22-slim

RUN apt-get update && apt-get install -y openssh-client && rm -rf /var/lib/apt/lists/*

# Install Claude Code CLI globally
RUN npm install -g @anthropic-ai/claude-code

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY dist/ dist/

# Run as non-root so --dangerously-skip-permissions works
RUN useradd -m -s /bin/bash office
RUN mkdir -p /app/data && chown -R office:office /app
USER office

CMD ["node", "dist/index.js"]
