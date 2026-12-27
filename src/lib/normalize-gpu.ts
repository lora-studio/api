import type { GpuVendor, VramTier } from "../schema/report.ts";

export interface NormalizedGpu {
  gpuSlug: string;
  gpuDisplay: string;
  vramTier: VramTier;
}

function classifyVramTier(vendor: GpuVendor, vramGb: number): VramTier {
  if (vendor === "cpu" || vramGb <= 0) {
    return "cpu";
  }
  if (vramGb <= 9) {
    return "8gb";
  }
  if (vramGb <= 13) {
    return "12gb";
  }
  if (vramGb <= 20) {
    return "16gb";
  }
  if (vramGb <= 28) {
    return "24gb";
  }
  return "32gb_plus";
}

function stripPrefixesAndSuffixes(rawName: string): string {
  return rawName
    .replaceAll(/\s*\([^)]*\)\s*/g, " ")
    .replace(/^NVIDIA\s+GeForce\s+/i, "")
    .replace(/^NVIDIA\s+/i, "")
    .replace(/^AMD\s+Radeon\s*\(TM\)\s*/i, "")
    .replace(/^AMD\s+Radeon\s+/i, "")
    .replace(/^Intel\s*\(R\)\s*/i, "")
    .replace(/^Intel\s+/i, "")
    .replace(/\bLaptop\s+GPU\b/i, "Laptop")
    .replace(/\bMobile\s+GPU\b/i, "Mobile")
    .replace(/\s+GPU$/i, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function inferGpuArch(
  vendor: GpuVendor,
  gpuArch: string | null | undefined,
  computeCapability: string | null | undefined,
): string | null {
  const explicit = gpuArch?.trim();
  if (explicit) {
    return explicit;
  }
  if (vendor !== "nvidia" || !computeCapability) {
    return null;
  }
  const parts = computeCapability.trim().split(".");
  if (parts.length < 2) {
    return null;
  }
  const major = Number.parseInt(parts[0] ?? "", 10);
  const minor = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) {
    return null;
  }
  if (major === 5) {
    return "maxwell";
  }
  if (major === 6) {
    return "pascal";
  }
  if (major === 7) {
    if (minor === 0 || minor === 2) {
      return "volta";
    }
    if (minor === 5) {
      return "turing";
    }
    return null;
  }
  if (major === 8) {
    if (minor === 0 || minor === 6 || minor === 7) {
      return "ampere";
    }
    if (minor === 9) {
      return "ada";
    }
    return null;
  }
  if (major === 9) {
    return "hopper";
  }
  if (major >= 10) {
    return "blackwell";
  }
  return null;
}

export function normalizeGpu(
  vendor: GpuVendor,
  rawName: string,
  vramTotalMb: number,
): NormalizedGpu {
  if (vendor === "cpu") {
    return {
      gpuSlug: "cpu-only",
      gpuDisplay: "CPU Only",
      vramTier: "cpu",
    };
  }

  const vramGb = Math.max(1, Math.round(vramTotalMb / 1024));
  const vramTier = classifyVramTier(vendor, vramGb);
  const cleaned = stripPrefixesAndSuffixes(rawName);
  const baseName = cleaned || rawName.trim() || "Unknown";

  const displayName =
    vendor === "apple" && !/^apple\b/i.test(baseName) ? `Apple ${baseName}` : baseName;

  const slugBase = slugify(baseName.replace(/^apple\s+/i, ""));
  const gpuSlug = `${vendor}-${slugBase || "unknown"}-${vramGb}gb`;
  const gpuDisplay = `${displayName} (${vramGb} GB)`;

  return {
    gpuSlug,
    gpuDisplay,
    vramTier,
  };
}
