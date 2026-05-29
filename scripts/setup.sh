#!/usr/bin/env bash
set -e

BOLD="\033[1m"
RESET="\033[0m"
GREEN="\033[32m"
YELLOW="\033[33m"
CYAN="\033[36m"

echo ""
echo -e "${BOLD}Guardian Agent - Setup${RESET}"
echo "=============================="
echo ""

# Check node
if ! command -v node &> /dev/null; then
  echo "node.js is required. Install from https://nodejs.org"
  exit 1
fi

NODE_VERSION=$(node --version | cut -d. -f1 | tr -d v)
if [ "$NODE_VERSION" -lt 18 ]; then
  echo "Node.js 18+ required (found $(node --version))"
  exit 1
fi

echo -e "${GREEN}node $(node --version) found${RESET}"

# Install contracts deps
echo ""
echo -e "${CYAN}Installing contract dependencies...${RESET}"
cd contracts && npm install --silent && cd ..

# Install backend deps
echo -e "${CYAN}Installing backend dependencies...${RESET}"
cd backend && npm install --silent && cd ..

# Install frontend deps
echo -e "${CYAN}Installing frontend dependencies...${RESET}"
cd frontend && npm install --silent && cd ..

# Create .env if it does not exist
if [ ! -f backend/.env ]; then
  cp backend/.env.example backend/.env
  echo ""
  echo -e "${YELLOW}backend/.env created from .env.example${RESET}"
  echo -e "${YELLOW}Fill in the following required values:${RESET}"
  echo "  AGENT_PRIVATE_KEY  - private key of the agent wallet (fund with test ETH)"
  echo "  VENICE_API_KEY     - from https://venice.ai/settings/api"
  echo "  SEPOLIA_RPC_URL    - optional, defaults to public endpoint"
fi

echo ""
echo -e "${BOLD}Setup complete.${RESET}"
echo ""
echo "Next steps:"
echo ""
echo "  1. Edit backend/.env with your keys"
echo ""
echo "  2. Deploy contracts to Sepolia:"
echo "     npm run deploy:sepolia"
echo "     (or local: start a node with 'npm run node', then 'npm run deploy:local')"
echo ""
echo "  3. Start the backend (in one terminal):"
echo "     npm run backend"
echo ""
echo "  4. Start the frontend (in another terminal):"
echo "     npm run frontend"
echo ""
echo "  5. Open http://localhost:3000 in your browser"
echo ""
echo -e "${CYAN}Sepolia faucets:${RESET}"
echo "  https://sepoliafaucet.com"
echo "  https://faucet.sepolia.dev"
echo ""
