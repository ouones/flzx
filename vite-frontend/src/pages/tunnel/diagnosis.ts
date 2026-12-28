import type { DiagnosisEntry } from "@/utils/diagnosis";

export interface DiagnosisResult {
  tunnelName: string;
  tunnelType: string;
  timestamp: number;
  results: DiagnosisEntry[];
}

export interface DiagnosisFallbackInput {
  tunnelName: string;
  description: string;
  message: string;
}

export const buildDiagnosisFallbackResult = ({
  tunnelName,
  description,
  message,
}: DiagnosisFallbackInput): DiagnosisResult => {
  return {
    tunnelName,
    tunnelType: "端口转发",
    timestamp: Date.now(),
    results: [
      {
        success: false,
        description,
        nodeName: "-",
        nodeId: "-",
        // Match the panel's default tunnel diagnosis target.
        targetIp: "www.bing.com",
        targetPort: 443,
        message,
      },
    ],
  };
};
