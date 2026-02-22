FROM node:22-slim

RUN apt-get update && apt-get install -y \
    git \
    openssh-client \
    curl \
    wget \
    jq \
    build-essential \
    python3 \
  && rm -rf /var/lib/apt/lists/*

# Install Claude Code CLI globally
RUN npm install -g @anthropic-ai/claude-code

# Install gh CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y gh && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY dist/ dist/
COPY entrypoint.sh .

# Run as non-root so --dangerously-skip-permissions works
RUN useradd -m -s /bin/bash office
RUN mkdir -p /app/data /home/office/workspace && chown -R office:office /app /home/office/workspace
USER office

# Git config for commits
RUN git config --global user.name "Office" && git config --global user.email "office@bot"

ENTRYPOINT ["bash", "entrypoint.sh"]
