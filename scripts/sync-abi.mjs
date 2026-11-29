import { readFile, writeFile, mkdir } from "node:fs/promises";

await mkdir("frontend/src/abi", { recursive: true });

for (const name of ["BountyEscrow", "TestToken", "WrappedEther"]) {
  const artifact = JSON.parse(
    await readFile(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"),
  );

  await writeFile(
    `frontend/src/abi/${name}.json`,
    JSON.stringify(artifact.abi, null, 2) + "\n",
  );
}
