import { Camera, FileSearch, ImageIcon, Paperclip } from "lucide-react";
import { useEffect, useState } from "react";
import { ChatControl } from "@/components/chat/control";
import { Dropdown, useDropdown } from "@/components/ui/dropdown";
import { Label } from "@/components/ui/label";
import type { ChatModelConfiguration } from "@/lib/features/foundation-model/config";
import { cn } from "@/lib/utils/helpers";

export interface AttachmentsControlProps {
  handleFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  supportedFiles: ChatModelConfiguration["supportedFiles"];
  /**
   * Mid-turn lock (ticket 03): the queue is plain text v1, so attaching
   * during an active Turn would compose something the worker would reject.
   */
  disabled?: boolean;
}

export const AttachmentsControl: React.FC<AttachmentsControlProps> = ({
  handleFileChange,
  supportedFiles,
  disabled = false,
}) => {
  const { getDropdownPopupProps, getDropdownTriggerProps, close } =
    useDropdown();

  return (
    <div className="relative">
      <ChatControl
        Icon={Paperclip}
        aria-label="Attach files"
        disabled={disabled}
        {...getDropdownTriggerProps()}
      />

      <Dropdown.Popup
        {...getDropdownPopupProps()}
        aria-label="Attachment options"
        variant="top-right"
        data-testid="attachment-menu"
      >
        <AttachmentOptions
          supportedFiles={supportedFiles}
          onFileChange={(e) => {
            close();
            handleFileChange(e);
          }}
        />
      </Dropdown.Popup>
    </div>
  );
};

export interface AttachmentOptionsProps {
  supportedFiles: ChatModelConfiguration["supportedFiles"];
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  itemClassName?: string;
}

/** The file pickers themselves, for any menu that offers attachments. */
export const AttachmentOptions: React.FC<AttachmentOptionsProps> = ({
  supportedFiles,
  onFileChange,
  itemClassName,
}) => {
  const [isCaptureSupported, setIsCaptureSupported] = useState(false);

  useEffect(() => {
    setIsCaptureSupported(checkCaptureSupported());
  }, []);

  const imageInputId = "image-input";
  const cameraInputId = "camera-input";
  const documentInputId = "document-input";

  return (
    <>
      {supportedFiles.includes("img") && (
        <>
          <Dropdown.Item
            as={Label}
            className={cn("text-sm", itemClassName)}
            htmlFor={imageInputId}
          >
            <ImageIcon className="w-5 h-5" /> <span>Image</span>
            <input
              id={imageInputId}
              type="file"
              accept="image/*"
              className="absolute w-0 h-0 overflow-hidden opacity-0"
              onChange={onFileChange}
              multiple
            />
          </Dropdown.Item>
          <>
            {isCaptureSupported && (
              <Dropdown.Item
                as={Label}
                className={cn("text-sm", itemClassName)}
                htmlFor={cameraInputId}
              >
                <Camera className="w-5 h-5" /> <span>Camera</span>
                <input
                  id={cameraInputId}
                  type="file"
                  accept="image/*"
                  className="absolute w-0 h-0 overflow-hidden opacity-0"
                  onChange={onFileChange}
                  capture="environment"
                  multiple
                />
              </Dropdown.Item>
            )}
          </>
        </>
      )}
      <Dropdown.Item as={Label} className={cn("text-sm", itemClassName)} htmlFor={documentInputId}>
        <FileSearch className="w-5 h-5" /> <span>Document</span>
        <input
          id={documentInputId}
          type="file"
          accept={
            supportedFiles.includes("pdf")
              ? "application/pdf,.md,.txt,.xml,.json"
              : ".md,.txt,.xml,.json"
          }
          className="absolute w-0 h-0 overflow-hidden opacity-0"
          onChange={onFileChange}
          capture="environment"
          multiple
        />
      </Dropdown.Item>
    </>
  );
};

const checkCaptureSupported = (): boolean => {
  const input = document.createElement("input");
  input.type = "file";
  return typeof input.capture !== "undefined";
};
