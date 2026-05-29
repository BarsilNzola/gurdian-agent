import hre from "hardhat";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();

  console.log("Deploying contracts with account:", deployer.address);
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Account balance:", ethers.formatEther(balance), "ETH\n");

  // Deploy GuardianPolicy
  console.log("Deploying GuardianPolicy...");
  const GuardianPolicy = await ethers.getContractFactory("GuardianPolicy");
  const guardianPolicy = await GuardianPolicy.deploy();
  await guardianPolicy.waitForDeployment();
  const policyAddress = await guardianPolicy.getAddress();
  console.log("GuardianPolicy deployed to:", policyAddress);

  // Deploy MockSmartAccount owned by deployer
  console.log("\nDeploying MockSmartAccount...");
  const MockSmartAccount = await ethers.getContractFactory("MockSmartAccount");
  const mockSmartAccount = await MockSmartAccount.deploy(deployer.address);
  await mockSmartAccount.waitForDeployment();
  const accountAddress = await mockSmartAccount.getAddress();
  console.log("MockSmartAccount deployed to:", accountAddress);

  const networkInfo = await ethers.provider.getNetwork();

  const deploymentInfo = {
    network: network.name,
    chainId: networkInfo.chainId.toString(),
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    contracts: {
      GuardianPolicy: policyAddress,
      MockSmartAccount: accountAddress,
    },
  };

  const outPath = join(__dirname, "../deployment.json");
  writeFileSync(outPath, JSON.stringify(deploymentInfo, null, 2));
  console.log("\nDeployment info written to deployment.json");

  // Export ABIs and addresses to backend and frontend
  const destinations = [
    join(__dirname, "../../backend/abis"),
    join(__dirname, "../../frontend/src/lib/abis"),
  ];

  for (const dest of destinations) {
    if (!existsSync(dest)) mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "addresses.json"), JSON.stringify(deploymentInfo.contracts, null, 2));
  }

  // Copy compiled ABIs
  for (const contractName of ["GuardianPolicy", "MockSmartAccount"]) {
    const artifactPath = join(
      __dirname,
      `../artifacts/contracts/${contractName}.sol/${contractName}.json`
    );
    if (existsSync(artifactPath)) {
      const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
      const abiJson = JSON.stringify(artifact.abi, null, 2);
      for (const dest of destinations) {
        writeFileSync(join(dest, `${contractName}.json`), abiJson);
      }
      console.log(`ABI exported: ${contractName}.json`);
    }
  }

  console.log("\nDone. Next steps:");
  console.log("  1. cp backend/.env.example backend/.env");
  console.log("  2. Fill in AGENT_PRIVATE_KEY and VENICE_API_KEY in backend/.env");
  console.log("  3. npm start in backend/");
  console.log("  4. npm run dev in frontend/");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
