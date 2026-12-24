import { useCallback, useState } from "react";
import { toast } from "sonner";
import type {
  FilePart,
  ImageFile,
  ImageResponse,
} from "@/lib/features/attachment/types";
import { handleFileUpload } from "@/lib/features/attachment/utils";

export interface UseGenerateTextParams {
  api: string;
}

interface GenerateTextParams {
  prompt?: string;
  onFinish?: (generatedText: string) => void;
  body?: Record<string, unknown>;
}

export interface UseGenerateTextReturn {
  text: string;
  isLoading: boolean;
  generate: (params?: GenerateTextParams) => Promise<void>;
  input: string;
  handleInputChange: (
    event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => void;
  handleFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
}

export type { ImageFile };

export const useGeneratedText = ({ api }: UseGenerateTextParams) => {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<ImageFile[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [input, setInput] = useState("");
  const [filesInput, setFilesInput] = useState<FilePart[]>([]);

  const generate = useCallback(
    async ({ prompt, onFinish, body }: GenerateTextParams = {}) => {
      setIsLoading(true);
      setText("");

      try {
        const response = await fetch(api, {
          method: "POST",
          body: JSON.stringify({
            message: {
              role: "user",
              parts: [{ type: "text", text: prompt || input }, ...filesInput],
            },
            ...body,
          }),
        });
        if (!response.ok) {
          throw new Error(response.statusText || String(response.status));
        }
        const json = (await response.json()) as {
          files?: ImageResponse[];
          text?: string;
        };
        if (json.files) {
          setFiles(
            json.files.map((file: ImageResponse) => ({
              url: `data:image/png;base64,${file.base64Data}`,
              mediaType: file.mediaType,
            }))
          );
        }
        if (typeof json.text === "string") {
          setText(json.text);
          onFinish?.(json.text);
        }
      } catch (error) {
        toast.error(`Error generating text: ${error}`);
        console.error("Error generating text:", error);
      } finally {
        setIsLoading(false);
      }
    },
    [api, filesInput, input]
  );

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setInput(event.target.value);
    },
    []
  );

  const clear = useCallback(() => {
    setText("");
    setFiles([]);
  }, []);

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      handleFileUpload(setFilesInput, e.target.files, ["img"]);
    },
    []
  );

  return {
    text,
    files,
    isLoading,
    generate,
    input,
    setInput,
    filesInput,
    setFilesInput,
    handleInputChange,
    handleFileChange,
    clear,
  };
};
