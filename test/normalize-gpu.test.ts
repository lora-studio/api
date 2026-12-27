import { describe, expect, it } from "vite-plus/test";
import { normalizeGpu } from "../src/lib/normalize-gpu.ts";

describe("normalizeGpu", () => {
  it("normalizes desktop NVIDIA RTX GPUs", () => {
    expect(normalizeGpu("nvidia", "NVIDIA GeForce RTX 3070", 8192)).toEqual({
      gpuSlug: "nvidia-rtx-3070-8gb",
      gpuDisplay: "RTX 3070 (8 GB)",
      vramTier: "8gb",
    });

    expect(normalizeGpu("nvidia", "NVIDIA GeForce RTX 4090", 24_564)).toEqual({
      gpuSlug: "nvidia-rtx-4090-24gb",
      gpuDisplay: "RTX 4090 (24 GB)",
      vramTier: "24gb",
    });
  });

  it("preserves Laptop GPU distinction", () => {
    expect(normalizeGpu("nvidia", "NVIDIA GeForce RTX 4070 Laptop GPU", 8188)).toEqual({
      gpuSlug: "nvidia-rtx-4070-laptop-8gb",
      gpuDisplay: "RTX 4070 Laptop (8 GB)",
      vramTier: "8gb",
    });
  });

  it("normalizes datacenter and DGX Spark GPUs", () => {
    expect(normalizeGpu("nvidia", "NVIDIA GB10", 131_072)).toEqual({
      gpuSlug: "nvidia-gb10-128gb",
      gpuDisplay: "GB10 (128 GB)",
      vramTier: "32gb_plus",
    });

    expect(normalizeGpu("nvidia", "NVIDIA H100 80GB HBM3", 81_559)).toEqual({
      gpuSlug: "nvidia-h100-80gb-hbm3-80gb",
      gpuDisplay: "H100 80GB HBM3 (80 GB)",
      vramTier: "32gb_plus",
    });
  });

  it("strips AMD codename suffixes in parentheses", () => {
    expect(normalizeGpu("amd", "AMD Radeon RX 6700 XT (navi22)", 12_272)).toEqual({
      gpuSlug: "amd-rx-6700-xt-12gb",
      gpuDisplay: "RX 6700 XT (12 GB)",
      vramTier: "12gb",
    });
  });

  it("normalizes Apple Silicon unified memory", () => {
    expect(normalizeGpu("apple", "Apple M3 Max", 65_536)).toEqual({
      gpuSlug: "apple-m3-max-64gb",
      gpuDisplay: "Apple M3 Max (64 GB)",
      vramTier: "32gb_plus",
    });
  });

  it("normalizes Intel Arc GPUs", () => {
    expect(normalizeGpu("intel", "Intel(R) Arc(TM) A770 Graphics", 16_384)).toEqual({
      gpuSlug: "intel-arc-a770-graphics-16gb",
      gpuDisplay: "Arc A770 Graphics (16 GB)",
      vramTier: "16gb",
    });
  });

  it("handles CPU-only mode", () => {
    expect(normalizeGpu("cpu", "No GPU", 0)).toEqual({
      gpuSlug: "cpu-only",
      gpuDisplay: "CPU Only",
      vramTier: "cpu",
    });
  });
});
