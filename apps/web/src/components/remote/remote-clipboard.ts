export const LONG_CLIPBOARD_TEXT_THRESHOLD = 8192;

export function parseImageMimeExtension(mediaType: string): string {
  return mediaType.split("/")[1]?.split(";")[0]?.split("+")[0]?.trim() || "png";
}

export interface PasteFromRemoteClipboardOptions {
  clipboard?: Partial<Clipboard> | undefined;
  onBeforeRead?: () => void;
  onFilesSelected: (files: File[]) => void | Promise<void>;
  onTextPaste: (clipText: string) => void;
  longTextFileThreshold?: number | undefined;
  onAfterImagePaste?: () => void;
  onAfterTextPaste?: () => void;
  onEmpty?: () => void;
  onReadError?: () => void;
  onError: (msg: string) => void;
  unsupportedErrorMessage?: string | undefined;
  emptyErrorMessage?: string | undefined;
  readErrorMessage: string;
}

export async function pasteFromRemoteClipboard({
  clipboard,
  onBeforeRead,
  onFilesSelected,
  onTextPaste,
  longTextFileThreshold,
  onAfterImagePaste,
  onAfterTextPaste,
  onEmpty,
  onReadError,
  onError,
  unsupportedErrorMessage,
  emptyErrorMessage,
  readErrorMessage,
}: PasteFromRemoteClipboardOptions): Promise<void> {
  onBeforeRead?.();
  if (!clipboard && unsupportedErrorMessage) {
    onError(unsupportedErrorMessage);
    return;
  }
  try {
    if (clipboard && typeof clipboard.read === "function") {
      const clipItems = await clipboard.read();
      const files: File[] = [];
      for (const item of clipItems) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = parseImageMimeExtension(imgType);
          files.push(
            new File([blob], `clipboard-${Date.now()}.${ext}`, {
              type: imgType,
            }),
          );
        }
      }
      if (files.length > 0) {
        await onFilesSelected(files);
        onAfterImagePaste?.();
        return;
      }
    }
    if (!clipboard || typeof clipboard.readText !== "function") {
      onError(readErrorMessage);
      onReadError?.();
      return;
    }
    const clipText = await clipboard.readText();
    if (clipText) {
      if (
        longTextFileThreshold !== undefined &&
        clipText.length > longTextFileThreshold
      ) {
        const textFile = new File([clipText], `clipboard-${Date.now()}.txt`, {
          type: "text/plain",
        });
        await onFilesSelected([textFile]);
      } else {
        onTextPaste(clipText);
      }
      onAfterTextPaste?.();
      return;
    }
    if (emptyErrorMessage) {
      onError(emptyErrorMessage);
    }
    onEmpty?.();
  } catch {
    onError(readErrorMessage);
    onReadError?.();
  }
}
