import { useRef, useState, type ReactNode } from "react";
import {
  CaretRight,
  FileText,
  Pulse,
  TextAlignLeft,
  X,
} from "@phosphor-icons/react";
import {
  WINDOWS_TRANSLATION_RUNTIME_URL,
  type NativePDFReadingJob,
  type TranslationRuntimeProgress,
} from "@interleaf/core";
import { Button } from "@interleaf/ui/components/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@interleaf/ui/components/alert-dialog";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@interleaf/ui/components/popover";
import type { TranslationSetup } from "./AssistanceControls";
import { ReadingTranslationProgress } from "./ReadingTranslationProgress";
import { openExternalLink } from "../reading-links";

export function PDFTranslationChooser({
  onFlow,
  onOriginal,
  flowNeedsConnection,
  originalLabel,
}: {
  onFlow: (trigger: HTMLButtonElement) => void;
  onOriginal: (trigger: HTMLButtonElement) => void;
  flowNeedsConnection?: boolean;
  originalLabel?: string;
}) {
  return (
    <div className="pdf-translation-empty">
      <div className="pdf-translation-chooser">
        <h2>选择翻译方式</h2>
        {!originalLabel && <p>这篇论文还没有译文。</p>}
        <div className="pdf-translation-options">
          <Button
            className="pdf-translation-option"
            variant="outline"
            onClick={(event) => onFlow(event.currentTarget)}
          >
            <TextAlignLeft aria-hidden="true" />
            <span>
              <strong>
                {flowNeedsConnection ? "配置 AI 连接" : "开始流式翻译"}
              </strong>
              <small>
                {flowNeedsConnection
                  ? "配置后即可开始流式翻译。"
                  : "逐段生成，完成一段即可阅读。"}
              </small>
            </span>
            <CaretRight aria-hidden="true" />
          </Button>
          <Button
            className="pdf-translation-option"
            variant="outline"
            onClick={(event) => onOriginal(event.currentTarget)}
          >
            <FileText aria-hidden="true" />
            <span>
              <strong>{originalLabel ?? "保留版式翻译"}</strong>
              <small>
                {originalLabel
                  ? "保留原页布局与图表位置。"
                  : "保留原页布局与图表位置，整篇生成后阅读。"}
              </small>
            </span>
            <CaretRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function PDFOriginalConfirmation({
  open,
  onOpenChange,
  onConfirm,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  returnFocus?: HTMLElement | null;
}) {
  const later = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        initialFocus={later}
        finalFocus={() => (returnFocus?.isConnected ? returnFocus : undefined)}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>开始保留版式翻译？</AlertDialogTitle>
          <AlertDialogDescription>
            将生成一份保留原文版面和图表位置的译文。耗时取决于论文长度和模型响应，可能需要等几分钟。等待期间可以继续阅读。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={later}>暂不生成</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>开始生成</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PDFTranslationTasks({
  running,
  children,
}: {
  running: number;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            className="pdf-translation-tasks-trigger"
            variant="outline"
            size="sm"
          />
        }
        aria-label={running > 0 ? `翻译任务（${running} 项进行中）` : undefined}
      >
        <Pulse aria-hidden="true" />
        翻译任务
        {running > 0 && (
          <span className="pdf-translation-task-count" aria-hidden="true">
            {running}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="pdf-translation-task-list"
      >
        <PopoverHeader className="pdf-translation-task-list-header">
          <PopoverTitle>翻译任务</PopoverTitle>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="关闭翻译任务"
            onClick={close}
          >
            <X aria-hidden="true" />
          </Button>
        </PopoverHeader>
        {typeof children === "function" ? children(close) : children}
      </PopoverContent>
    </Popover>
  );
}

export function PDFOriginalPending({
  job,
  busy,
  error,
  cancelling,
  onRetry,
  onCancel,
  onUseFlow,
  onViewSource,
  flowActionLabel = "使用流式翻译排版",
  translationSetup,
  runtime,
}: {
  job?: NativePDFReadingJob;
  busy: boolean;
  error: string;
  cancelling: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onUseFlow: (trigger: HTMLButtonElement) => void;
  onViewSource?: () => void;
  flowActionLabel?: string;
  translationSetup?: TranslationSetup;
  runtime?: {
    installRuntime?: () => void;
    runtimeProgress?: TranslationRuntimeProgress;
    runtimeNotice?: string;
  };
}) {
  const pending = job?.status === "preparing" || job?.status === "running";
  const progressUnavailable = !busy && !!error && pending;
  const runtimeProgress = runtime?.runtimeProgress;
  const runtimeStatus =
    runtimeProgress &&
    {
      download: "正在下载微软运行库",
      verify: "正在验证微软安装程序",
      install: "请在微软安装程序中完成安装",
    }[runtimeProgress.phase];
  const setupSection =
    translationSetup &&
    !busy &&
    (error.includes("AI 设置") || error.includes("OpenAI 兼容"))
      ? translationSetup.connectionRequired || error.includes("OpenAI 兼容")
        ? "connection"
        : "models"
      : undefined;
  return (
    <div className="native-pdf-state pdf-original-pending">
      {busy && (
        <ReadingTranslationProgress
          label="保留版式翻译进度"
          percent={job?.progress?.percent}
        />
      )}
      {(!busy || error) && (
        <p role="status" title={progressUnavailable ? error : undefined}>
          {runtimeStatus ||
            (progressUnavailable
              ? "暂无法获取进度"
              : error || "保留版式译文暂不可用")}
        </p>
      )}
      {runtimeProgress?.phase === "download" && (
        <ReadingTranslationProgress
          label="微软运行库下载进度"
          percent={
            runtimeProgress.total
              ? (100 * runtimeProgress.received) / runtimeProgress.total
              : undefined
          }
        />
      )}
      {runtime?.runtimeNotice && <p role="status">{runtime.runtimeNotice}</p>}
      <div className="native-pdf-state-actions">
        {setupSection && translationSetup && (
          <Button
            variant="outline"
            size="sm"
            onClick={(event) =>
              translationSetup.open(setupSection, event.currentTarget)
            }
          >
            {setupSection === "connection" ? "配置 AI 连接" : "配置翻译模型"}
          </Button>
        )}
        {!busy && runtime && !runtimeProgress && (
          <>
            {runtime.installRuntime && (
              <Button
                variant="outline"
                size="sm"
                onClick={runtime.installRuntime}
              >
                安装运行库
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openExternalLink(WINDOWS_TRANSLATION_RUNTIME_URL)}
            >
              从微软官网下载
            </Button>
          </>
        )}
        {!busy && !runtimeProgress && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            {runtime ? "已安装，重试" : "重试"}
          </Button>
        )}
        {busy && job?.id && (
          <Button
            variant="outline"
            size="sm"
            disabled={cancelling}
            onClick={onCancel}
          >
            {cancelling ? "正在取消…" : "取消生成"}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={(event) => onUseFlow(event.currentTarget)}
        >
          {flowActionLabel}
        </Button>
        {onViewSource && (
          <Button variant="ghost" size="sm" onClick={onViewSource}>
            查看原文
          </Button>
        )}
      </div>
      {busy && pending && !cancelling && (
        <p className="native-pdf-background-hint">
          可以继续读原文，或返回书库。任务会在后台继续。
        </p>
      )}
    </div>
  );
}
