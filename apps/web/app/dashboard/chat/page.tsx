"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/stores";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { MultiStepLoader } from "@/components/ui/multi-step-loader";
import {
  IconSend,
  IconSparkles,
  IconUser,
  IconMicrophone,
  IconPlayerStop,
  IconExternalLink,
  IconWaveSine,
  IconPlayerPlay,
  IconDeviceFloppy,
  IconTrash,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { apiFetch, agentFetch, AGENT_URL } from "@/lib/api";
import { ForgeVoiceModal } from "@/components/echo-prism-voice-modal";
import { ChatMessageContent } from "@/components/chat-message-content";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const WS_URL = AGENT_URL.replace(/^http/, "ws");

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: Date;
  runLink?: { workflowId: string; runId: string; name: string };
  citations?: Array<{
    title: string;
    url: string;
    summary: string;
    source: string;
    confidence: number;
  }>;
  memoryUsed?: boolean;
}

const QUICK_CHIPS = [
  "Debug this production issue",
  "Research latest release notes",
  "Have we solved this before?",
  "Remember this architecture",
];

function AdhocRunCta({
  workflowId,
  runId,
  name,
  onSave,
  onDiscard,
}: {
  workflowId: string;
  runId: string;
  name: string;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiFetch(`/api/workflows/${workflowId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ephemeral: false }),
      });
      if (res.ok) onSave();
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    setDiscarding(true);
    try {
      const res = await apiFetch(`/api/workflows/${workflowId}`, {
        method: "DELETE",
      });
      if (res.ok) onDiscard();
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <div className="border-t border-[#A577FF]/20 px-6 py-4 flex items-center justify-between gap-4">
      <p className="text-sm text-gray-600">
        Run in progress:{" "}
        <a
          href={`/dashboard/workflows/${workflowId}/runs/${runId}`}
          className="font-medium text-[#A577FF] hover:underline"
        >
          Track run: {name}
        </a>
      </p>
      <div className="flex shrink-0 items-center gap-4">
        <Button
          size="sm"
          onClick={handleSave}
          disabled={saving || discarding}
          className="rounded-lg bg-[#A577FF] px-4 py-2 text-white hover:opacity-90"
        >
          <IconDeviceFloppy className="h-3.5 w-3.5 mr-1.5" />
          Save as workflow
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleDiscard}
          disabled={saving || discarding}
          className="rounded-lg border-[#A577FF]/40 text-[#150A35] hover:bg-[#A577FF]/10"
        >
          <IconTrash className="h-3.5 w-3.5 mr-1.5" />
          Discard
        </Button>
      </div>
    </div>
  );
}

const SYNTHESIS_STEPS = [
  { text: "Searching memory..." },
  { text: "Researching live sources..." },
  { text: "Analyzing evidence..." },
  { text: "Preparing response..." },
];

export default function ChatPage() {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hi! I'm Forge, your conversational AI engineering teammate. I can debug issues, explain code, research live documentation with Bright Data, and recall engineering decisions from Moss memory.",
      timestamp: new Date(),
    },
  ]);
  const [input, setInput] = useState("");
  const [isConnected, setIsConnected] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [synthesizedWorkflow, setSynthesizedWorkflow] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [isDictating, setIsDictating] = useState(false);
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const user = useAuthStore((s) => s.user);
  const loading = useAuthStore((s) => s.loading);
  const getIdToken = useAuthStore((s) => s.getIdToken);
  const [pendingRunLink, setPendingRunLink] = useState<Message["runLink"] | null>(null);
  const [adhocWorkflow, setAdhocWorkflow] = useState<{
    workflowId: string;
    runId: string;
    name: string;
  } | null>(null);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [pendingCitations, setPendingCitations] = useState<Message["citations"]>([]);
  const [pendingMemoryUsed, setPendingMemoryUsed] = useState(false);

  // Text-mode WS (no audio)
  const wsRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (user) {
      getIdToken().then(setToken);
    } else {
      queueMicrotask(() => setToken(null));
      if (!loading && !user) router.replace("/signin");
    }
  }, [user, loading, getIdToken, router]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const addAssistantMessage = useCallback(
    (
      text: string,
      runLink?: Message["runLink"],
      citations?: Message["citations"],
      memoryUsed?: boolean,
    ) => {
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          role: "assistant" as const,
          text,
          timestamp: new Date(),
          runLink,
          citations,
          memoryUsed,
        },
      ]);
    },
    [],
  );

  const startScreenRecording = useCallback(
    async (t: string) => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
        const chunks: Blob[] = [];
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = async () => {
          stream.getTracks().forEach((tr) => tr.stop());
          const blob = new Blob(chunks, { type: "video/webm" });
          const formData = new FormData();
          formData.append("video", blob, "recording.webm");
          formData.append("workflow_name", "Screen-Recorded Workflow");
          const resp = await agentFetch("/api/synthesize", {
            method: "POST",
            body: formData,
          });
          if (resp.ok) {
            const data = (await resp.json()) as {
              workflow_id: string;
              workflow_name?: string;
            };
            addAssistantMessage(
              "Screen recording processed! Your workflow has been created.",
              {
                workflowId: data.workflow_id,
                runId: "",
                name: data.workflow_name || "New Workflow",
              },
            );
          }
          setIsSynthesizing(false);
        };
        setIsSynthesizing(true);
        addAssistantMessage(
          "Recording started. When you stop sharing, I'll synthesize the workflow.",
        );
        recorder.start();
        setTimeout(
          () => {
            if (recorder.state === "recording") recorder.stop();
          },
          5 * 60 * 1000,
        );
      } catch {
        addAssistantMessage("Screen recording was cancelled.");
      }
    },
    [addAssistantMessage],
  );

  const connectRef = useRef<(t: string) => void>(() => {});
  const connectWebSocket = useCallback(
    (t: string) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) return;
      // mode=text → TEXT modality, no audio blobs
      const ws = new WebSocket(
        `${WS_URL}/ws/chat?token=${encodeURIComponent(t)}&mode=text`,
      );
      wsRef.current = ws;

      ws.onopen = () => setIsConnected(true);
      ws.onclose = () => {
        setIsConnected(false);
        setTimeout(() => connectRef.current(t), 2000);
      };
      ws.onerror = () => setIsConnected(false);

      ws.onmessage = (event) => {
        // Text-mode never sends audio blobs
        if (event.data instanceof Blob) return;
        try {
          const data = JSON.parse(event.data as string) as Record<
            string,
            unknown
          >;
          if (data.type === "text" && data.text) {
            const runLink =
              (data.runLink as Message["runLink"]) ?? pendingRunLink ?? undefined;
            addAssistantMessage(
              data.text as string,
              runLink,
              pendingCitations,
              pendingMemoryUsed,
            );
            setPendingRunLink(null);
            setPendingCitations([]);
            setPendingMemoryUsed(false);
            setAgentStatus(null);
          } else if (data.type === "status" && data.text) {
            setAgentStatus(data.text as string);
          } else if (data.type === "memory_used") {
            setPendingMemoryUsed(true);
          } else if (data.type === "citations" && Array.isArray(data.citations)) {
            setPendingCitations(data.citations as Message["citations"]);
          } else if (data.type === "run_started" && data.runLink) {
            const rl = data.runLink as {
              workflowId: string;
              runId: string;
              name: string;
              ephemeral?: boolean;
            };
            setPendingRunLink({
              workflowId: rl.workflowId,
              runId: rl.runId,
              name: rl.name,
            });
            if (rl.ephemeral) {
              setAdhocWorkflow({
                workflowId: rl.workflowId,
                runId: rl.runId,
                name: rl.name,
              });
            }
          } else if (
            data.type === "tool_call" &&
            (data.name === "synthesize_from_description" || data.name === "run_adhoc")
          ) {
            setIsSynthesizing(true);
            if (data.name === "synthesize_from_description") setSynthesizedWorkflow(null);
          } else if (data.type === "synthesis_complete") {
            setIsSynthesizing(false);
            setSynthesizedWorkflow({
              id: data.workflow_id as string,
              name: (data.workflow_name as string) || "New Workflow",
            });
          } else if (data.type === "turn_complete") {
            setAgentStatus(null);
          } else if (
            data.type === "control" &&
            data.action === "start_screen_recording"
          ) {
            startScreenRecording(t);
          } else if (data.type === "error") {
            addAssistantMessage(`Error: ${data.text as string}`);
          }
        } catch {
          // ignore non-JSON
        }
      };
    },
    [addAssistantMessage, startScreenRecording, pendingRunLink, pendingCitations, pendingMemoryUsed],
  );
  useEffect(() => {
    connectRef.current = connectWebSocket;
  }, [connectWebSocket]);

  useEffect(() => {
    if (token) connectWebSocket(token);
    return () => {
      wsRef.current?.close();
    };
  }, [token, connectWebSocket]);

  function addUserMessage(text: string) {
    setMessages((prev) => [
      ...prev,
      { id: Date.now().toString(), role: "user", text, timestamp: new Date() },
    ]);
  }

  function sendTextMessage(text: string) {
    if (
      !text.trim() ||
      !wsRef.current ||
      wsRef.current.readyState !== WebSocket.OPEN
    )
      return;
    addUserMessage(text);
    wsRef.current.send(JSON.stringify({ type: "text", text }));
    setInput("");
    // Clear previous synthesized workflow and ad-hoc CTAs when user sends a new message
    setSynthesizedWorkflow(null);
    setAdhocWorkflow(null);
    setPendingCitations([]);
    setPendingMemoryUsed(false);
    setAgentStatus("Searching memory...");
  }

  function toggleDictation() {
    const SpeechRecognitionAPI =
      typeof window !== "undefined" &&
      (window.SpeechRecognition ||
        (
          window as unknown as {
            webkitSpeechRecognition: typeof SpeechRecognition;
          }
        ).webkitSpeechRecognition);

    if (!SpeechRecognitionAPI) return;

    if (isDictating) {
      recognitionRef.current?.stop();
      setIsDictating(false);
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setInput(transcript);
    };

    recognition.onend = () => setIsDictating(false);
    recognition.onerror = () => setIsDictating(false);

    recognitionRef.current = recognition;
    recognition.start();
    setIsDictating(true);
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendTextMessage(input);
    }
  };

  return (
    <>
      {/* Synthesis fullscreen loader */}
      <MultiStepLoader
        loadingStates={SYNTHESIS_STEPS}
        loading={isSynthesizing}
        duration={1800}
        loop={false}
      />

      <div className="flex h-full flex-col bg-white rounded-tl-2xl border border-[#A577FF]/20">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#A577FF]/20 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-linear-to-br from-[#A577FF] to-[#7C3AED]">
              <IconSparkles className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-[#1A1A2E]">
                Forge
              </h1>
              <p className="text-xs text-gray-400">
                {isConnected ? (
                  <span className="flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Connected
                  </span>
                ) : (
                  <span className="text-gray-400">Connecting...</span>
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsVoiceModalOpen(true)}
              className="flex items-center gap-1.5 border-[#A577FF]/40 text-[#A577FF] bg-[#A577FF]/10 hover:bg-[#A577FF]/20 text-xs"
            >
              <IconWaveSine className="h-3.5 w-3.5" />
              Forge Voice
            </Button>
            <Badge
              variant="outline"
              className="border-[#A577FF]/40 text-[#A577FF] bg-[#A577FF]/10 text-xs"
            >
              Bright Data + Moss
            </Badge>
          </div>
        </div>

        {/* Messages */}
        <ScrollArea className="flex-1 px-6 py-4">
          <div className="flex flex-col gap-4">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  "flex gap-3 max-w-[80%]",
                  msg.role === "user" ? "ml-auto flex-row-reverse" : "mr-auto",
                )}
              >
                <div
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
                    msg.role === "user"
                      ? "bg-[#A577FF] text-white"
                      : "bg-linear-to-br from-[#A577FF] to-[#7C3AED] text-white",
                  )}
                >
                  {msg.role === "user" ? (
                    <IconUser className="h-4 w-4" />
                  ) : (
                    <IconSparkles className="h-4 w-4" />
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <div
                    className={cn(
                      "rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
                      msg.role === "user"
                        ? "bg-[#A577FF] text-white rounded-tr-sm"
                        : "bg-[#F5F3FF] text-[#1A1A2E] border border-[#A577FF]/20 rounded-tl-sm",
                    )}
                  >
                    <ChatMessageContent>{msg.text}</ChatMessageContent>
                  </div>
                  {msg.role === "assistant" && msg.memoryUsed && (
                    <span className="w-fit rounded-full border border-[#21C4DD]/30 bg-[#21C4DD]/10 px-2 py-0.5 text-[10px] font-medium text-[#087B8E]">
                      Moss memory contributed
                    </span>
                  )}
                  {msg.role === "assistant" && msg.citations && msg.citations.length > 0 && (
                    <div className="mt-2 space-y-1 rounded-lg border border-[#A577FF]/20 bg-white/70 p-2">
                      <p className="text-[10px] font-medium uppercase tracking-wide text-gray-500">
                        Bright Data citations
                      </p>
                      {msg.citations.slice(0, 3).map((citation) => (
                        <a
                          key={`${citation.url}-${citation.title}`}
                          href={citation.url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-start gap-1.5 text-xs text-[#A577FF] hover:underline"
                        >
                          <IconExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>
                            {citation.title || citation.source}
                            <span className="text-gray-400">
                              {" "}
                              {Math.round((citation.confidence || 0) * 100)}%
                            </span>
                          </span>
                        </a>
                      ))}
                    </div>
                  )}
                  {msg.runLink && msg.runLink.runId && (
                    <a
                      href={`/dashboard/workflows/${msg.runLink.workflowId}/runs/${msg.runLink.runId}`}
                      className="flex items-center gap-1 text-xs text-[#A577FF] hover:underline"
                    >
                      <IconExternalLink className="h-3 w-3" />
                      Track run: {msg.runLink.name}
                    </a>
                  )}
                  <span className="text-[10px] text-gray-400">
                    {msg.timestamp.toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
        </ScrollArea>

        {/* Synthesized workflow CTA — shown after synthesis completes */}
        {synthesizedWorkflow && !isSynthesizing && (
          <div className="border-t border-[#A577FF]/20 px-6 py-3 flex items-center justify-between gap-4">
            <p className="text-sm text-gray-600">
              Workflow ready:{" "}
              <span className="font-medium text-[#1A1A2E]">
                {synthesizedWorkflow.name}
              </span>
            </p>
            <a
              href={`/dashboard/workflows/${synthesizedWorkflow.id}`}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-[#A577FF] px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 transition-opacity"
            >
              <IconPlayerPlay className="h-3.5 w-3.5" />
              Run it
            </a>
          </div>
        )}

        {/* Ad-hoc run CTA — Save as workflow / Discard */}
        {adhocWorkflow && !isSynthesizing && (
          <AdhocRunCta
            workflowId={adhocWorkflow.workflowId}
            runId={adhocWorkflow.runId}
            name={adhocWorkflow.name}
            onSave={() => setAdhocWorkflow(null)}
            onDiscard={() => setAdhocWorkflow(null)}
          />
        )}

        {/* Quick chips */}
        <div className="flex gap-2 overflow-x-auto px-6 pb-2 scrollbar-hide">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip}
              onClick={() => sendTextMessage(chip)}
              className="shrink-0 rounded-full border border-[#A577FF]/30 bg-[#F5F3FF] px-3 py-1 text-xs text-[#A577FF] hover:bg-[#A577FF]/10 transition-colors"
            >
              {chip}
            </button>
          ))}
        </div>

        {agentStatus && (
          <div className="border-t border-[#A577FF]/10 px-6 py-2 text-xs text-gray-500">
            {agentStatus}
          </div>
        )}

        {/* Input area */}
        <div className="flex items-center gap-3 border-t border-[#A577FF]/20 px-6 py-4">
          {/* Dictation mic — fills input box only, no live audio streaming */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={toggleDictation}
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all",
                  isDictating
                    ? "bg-red-500 text-white animate-pulse ring-2 ring-red-400/50"
                    : "bg-[#A577FF]/10 text-[#A577FF] hover:bg-[#A577FF]/20",
                )}
              >
                {isDictating ? (
                  <IconPlayerStop className="h-4 w-4" />
                ) : (
                  <IconMicrophone className="h-4 w-4" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {isDictating ? "Stop dictation" : "Dictate message"}
            </TooltipContent>
          </Tooltip>

          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isDictating ? "Listening..." : "Message Forge..."}
            className="flex-1 border-[#A577FF]/30 bg-[#F5F3FF] placeholder:text-gray-400 focus-visible:ring-[#A577FF]/50"
            disabled={!isConnected}
          />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={() => sendTextMessage(input)}
                disabled={!input.trim() || !isConnected}
                className="h-10 w-10 shrink-0 rounded-full bg-linear-to-r from-[#A577FF] to-[#7C3AED] p-0 text-white hover:opacity-90"
              >
                <IconSend className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Send message</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* ForgeVoice fullscreen modal — owns its own WebSocket (mode=voice) */}
      <ForgeVoiceModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        token={token}
      />
    </>
  );
}
