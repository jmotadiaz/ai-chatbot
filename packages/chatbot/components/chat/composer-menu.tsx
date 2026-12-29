"use client";

import { startTransition, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Plus,
  Settings2,
  X,
} from "lucide-react";
import {
  CHAT_MODE_ICONS,
  CHAT_MODE_LABELS,
} from "@/components/chat/chat-mode-display";
import {
  AttachmentOptions,
  type AttachmentsControlProps,
} from "@/components/chat/attachments/control";
import { ChatControl } from "@/components/chat/control";
import {
  hasSettingsFields,
  SettingsFields,
  type SettingsFieldsProps,
} from "@/components/chat/controls/settings-control";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { CHAT_MODES, type ChatMode } from "@/lib/features/chat/types";
import { cn } from "@/lib/utils/helpers";

export interface ChatComposerMenuProps {
  attachments: Pick<
    AttachmentsControlProps,
    "supportedFiles" | "handleFileChange"
  >;
  /** Omitted in project chats, where the chat mode is fixed by the project. */
  chatMode?: {
    value: ChatMode;
    onValueChange: (value: ChatMode) => void;
  };
  settings: SettingsFieldsProps;
}

type View = "root" | "mode" | "settings";

const ROW_CLASS =
  "flex h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-0 text-left text-sm text-foreground transition-colors first:pt-0 last:pb-0 hover:bg-secondary-accent lg:h-9";

/**
 * Message controls other than the model, the prompt refiner and send:
 * attachments, chat mode and generation settings in one popup menu.
 */
export const ChatComposerMenu: React.FC<ChatComposerMenuProps> = ({
  attachments,
  chatMode,
  settings,
}) => {
  const [open, setOpenState] = useState(false);
  const [view, setView] = useState<View>("root");

  const setOpen = (next: boolean) => {
    startTransition(() => {
      if (next) setView("root");
      setOpenState(next);
    });
  };
  const close = () => setOpen(false);
  const showSettings = hasSettingsFields(settings);
  const CurrentModeIcon = chatMode
    ? CHAT_MODE_ICONS[chatMode.value]
    : null;

  const heading = (title: string) => (
    <div className="flex h-11 items-center gap-1 lg:h-10">
      <Button
        variant="icon"
        size="icon"
        type="button"
        aria-label="Back"
        title="Back"
        className="size-10 lg:size-8"
        onClick={() => setView("root")}
      >
        <ArrowLeft className="size-4" />
      </Button>
      <span className="flex-1 truncate text-sm font-medium">{title}</span>
      <Button
        variant="icon"
        size="icon"
        type="button"
        aria-label="Close menu"
        title="Close"
        className="size-10 lg:size-8"
        onClick={close}
      >
        <X className="size-4" />
      </Button>
    </div>
  );

  return (
    <Dropdown.Container data-testid="chat-composer-menu">
      <ChatControl
        Icon={Plus}
        aria-label="Message options"
        title="Attach files, chat mode and settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      <Dropdown.Popup
        isShown={open}
        close={close}
        variant="responsive-top-right"
        className={view === "settings" ? "lg:w-88" : "lg:w-68"}
        avoidKeyboard
        role="dialog"
        aria-label="Message options"
      >
        {view === "root" && (
          <div className="p-1">
            <div
              role="group"
              aria-label="Attachment options"
              className="mb-1 border-b border-border pb-1"
            >
              <AttachmentOptions
                supportedFiles={attachments.supportedFiles}
                onFileChange={(event) => {
                  close();
                  attachments.handleFileChange(event);
                }}
                itemClassName={cn(
                  ROW_CLASS,
                  "font-normal [&_svg]:size-[18px] [&_svg]:text-muted-foreground",
                )}
              />
            </div>
            {chatMode && (
              <button
                type="button"
                className={ROW_CLASS}
                onClick={() => setView("mode")}
              >
                {CurrentModeIcon && <CurrentModeIcon size={18} />}
                <span className="flex-1">Chat mode</span>
                <span className="text-muted-foreground">
                  {CHAT_MODE_LABELS[chatMode.value]}
                </span>
                <ChevronRight
                  size={14}
                  className="text-muted-foreground"
                />
              </button>
            )}
            {showSettings && (
              <button
                type="button"
                className={ROW_CLASS}
                onClick={() => setView("settings")}
              >
                <Settings2
                  size={18}
                  className="text-muted-foreground"
                />
                <span className="flex-1">Model settings</span>
                <ChevronRight
                  size={14}
                  className="text-muted-foreground"
                />
              </button>
            )}
          </div>
        )}
        {view === "mode" && chatMode && (
          <div className="p-1">
            {heading("Chat mode")}
            <div role="menu" aria-label="Chat mode">
              {CHAT_MODES.map((mode) => {
                const ModeIcon = CHAT_MODE_ICONS[mode];
                return (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={mode === chatMode.value}
                    className={ROW_CLASS}
                    onClick={() => {
                      chatMode.onValueChange(mode);
                      close();
                    }}
                  >
                    <ModeIcon size={18} />
                    <span className="flex-1">
                      {CHAT_MODE_LABELS[mode]}
                    </span>
                    {mode === chatMode.value && <Check size={16} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {view === "settings" && (
          <div className="p-1">
            {heading("Model settings")}
            <SettingsFields {...settings} />
          </div>
        )}
      </Dropdown.Popup>
    </Dropdown.Container>
  );
};
