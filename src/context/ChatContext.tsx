'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { ChatSession, ChatMessage, CitationSource } from '@/types';
import { api } from '@/lib/client/api';
import { useStudentAuth } from './StudentAuthContext';

export interface ChatItem extends ChatSession {
  messages: ChatMessage[];
  /** True when older messages exist beyond what has been loaded */
  hasOlder?: boolean;
}

interface ChatContextValue {
  chats: ChatItem[];
  currentChatId: string | null;
  isStreaming: boolean;
  isInitialLoading: boolean;
  handleNewChat: (title?: string) => Promise<string | null>;
  handleSelectChat: (chatId: string) => void;
  loadOlderMessages: (chatId: string) => Promise<void>;
  handleSendMessage: (
    text: string,
    contextFilter?: { document_id?: string; subject?: string; file_name?: string; module?: string; chapter_id?: string },
    options?: { regenerate?: boolean }
  ) => Promise<void>;
  handleRegenerate: () => Promise<void>;
  exportChat: (chatId: string) => Promise<void>;
  handlePinChat: (chatId: string) => Promise<void>;
  handleDeleteChat: (chatId: string) => Promise<void>;
  initializeChats: () => Promise<void>;
}

const ChatContext = createContext<ChatContextValue | null>(null);

function sortChats(items: ChatItem[]): ChatItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) {
      return a.is_pinned ? -1 : 1;
    }
    // For pinned chats: First Come First Served (earlier pins stay higher -> ASCENDING)
    if (a.is_pinned && b.is_pinned) {
      const pinA = new Date(a.pinned_at || a.created_at || 0).getTime();
      const pinB = new Date(b.pinned_at || b.created_at || 0).getTime();
      return pinA - pinB;
    }
    // For unpinned chats: Most recently updated -> DESCENDING
    const timeA = new Date(a.updated_at || a.created_at || 0).getTime();
    const timeB = new Date(b.updated_at || b.created_at || 0).getTime();
    return timeB - timeA;
  });
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, isAuthenticated } = useStudentAuth();
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(true);

  const initializeChats = useCallback(async () => {
    if (!isAuthenticated) {
      setChats([]);
      setCurrentChatId(null);
      setIsInitialLoading(false);
      return;
    }

    try {
      setIsInitialLoading(true);
      const res = await api.sessions.list();
      const sessions = res.sessions || [];

      if (sessions.length > 0) {
        const loadedChats: ChatItem[] = sessions.map((s: any) => ({
          ...s,
          id: s.session_id || s.id,
          session_id: s.session_id || s.id,
          messages: [],
        }));

        const sorted = sortChats(loadedChats);
        setChats(sorted);
        setCurrentChatId(sorted[0].id);

        // Fetch messages for active session
        try {
          const msgRes = await api.sessions.getMessages(loadedChats[0].id);
          const msgs = msgRes.messages || [];
          setChats((prev) =>
            prev.map((c) =>
              c.id === loadedChats[0].id ? { ...c, messages: msgs, hasOlder: Boolean(msgRes.has_more) } : c
            )
          );
        } catch {}
      } else {
        // Create initial session
        const newSession = await api.sessions.create('Welcome Chat');
        const initialChat: ChatItem = {
          ...newSession,
          id: newSession.session_id,
          messages: [
            {
              role: 'assistant',
              content: `Hello ${user?.displayName || 'Student'}! 👋 I am **Curio**, your AI Socratic Academic Tutor.\n\nAsk me any concept, equation, or topic from your course syllabus and I'll help guide your understanding!`,
            },
          ],
        };
        setChats([initialChat]);
        setCurrentChatId(initialChat.id);
      }
    } catch (err) {
      console.error('Failed to initialize chats:', err);
    } finally {
      setIsInitialLoading(false);
    }
  }, [isAuthenticated, user?.displayName]);

  useEffect(() => {
    if (isAuthenticated) {
      initializeChats();
    }
  }, [isAuthenticated, initializeChats]);

  const handleSelectChat = async (chatId: string) => {
    setCurrentChatId(chatId);
    const existing = chats.find((c) => c.id === chatId);
    if (existing && existing.messages.length === 0) {
      try {
        const msgRes = await api.sessions.getMessages(chatId);
        const msgs = msgRes.messages || [];
        setChats((prev) =>
          prev.map((c) =>
            c.id === chatId ? { ...c, messages: msgs, hasOlder: Boolean(msgRes.has_more) } : c
          )
        );
      } catch (err) {
        console.error('Failed to fetch messages:', err);
      }
    }
  };

  /** Fetch one older page of messages for the given chat (cursor = oldest loaded). */
  const loadOlderMessages = useCallback(async (chatId: string) => {
    const chat = chats.find((c) => c.id === chatId);
    if (!chat || chat.messages.length === 0 || !chat.hasOlder) return;
    const oldest = chat.messages[0]?.created_at;
    try {
      const msgRes = await api.sessions.getMessages(chatId, { before: oldest, limit: 50 });
      const older = (msgRes.messages || []).filter((m: any) => !chat.messages.some((x) => x.id === m.id));
      setChats((prev) =>
        prev.map((c) =>
          c.id === chatId
            ? {
                ...c,
                messages: [...older, ...c.messages],
                hasOlder: Boolean(msgRes.has_more),
              }
            : c
        )
      );
    } catch (err) {
      console.error('Failed to load earlier messages:', err);
    }
  }, [chats]);

  const handleNewChat = async (title = 'New Chat'): Promise<string | null> => {
    try {
      const newSession = await api.sessions.create(title);
      const newChat: ChatItem = {
        ...newSession,
        id: newSession.session_id,
        messages: [
          {
            role: 'assistant',
            content: `New session started. What topic or doubt would you like to explore today?`,
          },
        ],
      };

      setChats((prev) => sortChats([newChat, ...prev]));
      setCurrentChatId(newChat.id);
      return newChat.id;
    } catch (err) {
      console.error('Failed to create new chat:', err);
      return null;
    }
  };

  const exportChat = useCallback(
    async (chatId: string) => {
      const chat = chats.find((c) => c.id === chatId);
      if (!chat) return;
      let messages: ChatMessage[] = chat.messages;
      if (messages.length === 0) {
        try {
          const res = await api.sessions.getMessages(chatId);
          messages = res.messages || [];
        } catch {
          return;
        }
      }
      if (messages.length === 0) return;
      const lines: string[] = [
        `# ${chat.title || 'Curio Chat'}`,
        '',
        `_Exported from Curio on ${new Date().toLocaleString()}_`,
        '',
      ];
      for (const m of messages) {
        if (m.role === 'user') {
          lines.push(`## You`, '', m.content, '');
        } else {
          lines.push(`## Curio`, '', m.content, '');
          if (m.sources && m.sources.length > 0) {
            lines.push('**Sources:**');
            for (const s of m.sources) {
              lines.push(`- ${s.title || s.file_name || 'Document'}${s.page ? ` (p. ${s.page})` : ''}`);
            }
            lines.push('');
          }
        }
        lines.push('---', '');
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = (chat.title || 'chat').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().slice(0, 60) || 'chat';
      a.download = `${safeName}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    [chats]
  );

  const handlePinChat = async (chatId: string) => {
    const chat = chats.find((c) => c.id === chatId);
    if (!chat) return;

    const newPinned = !chat.is_pinned;
    const nowIso = new Date().toISOString();
    try {
      await api.sessions.update(chatId, { is_pinned: newPinned });
      setChats((prev) =>
        sortChats(
          prev.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  is_pinned: newPinned,
                  pinned_at: newPinned ? c.pinned_at || nowIso : null,
                  updated_at: nowIso,
                }
              : c
          )
        )
      );
    } catch (err) {
      console.error('Failed to pin chat:', err);
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    try {
      await api.sessions.delete(chatId);
      const remaining = chats.filter((c) => c.id !== chatId);
      setChats(remaining);
      if (currentChatId === chatId) {
        setCurrentChatId(remaining[0]?.id || null);
      }
    } catch (err) {
      console.error('Failed to delete chat:', err);
    }
  };

  const handleSendMessage = async (
    text: string,
    contextFilter?: { document_id?: string; subject?: string; file_name?: string; module?: string; chapter_id?: string },
    options?: { regenerate?: boolean }
  ) => {
    if (!text.trim() || isStreaming) return;

    let targetChatId = currentChatId;
    if (!targetChatId) {
      targetChatId = await handleNewChat(text.slice(0, 30));
      if (!targetChatId) return;
    }
    const regenerate = options?.regenerate === true;
    const existingMessages = chats.find((c) => c.id === targetChatId)?.messages ?? [];
    const previousAssistant = regenerate && existingMessages[existingMessages.length - 1]?.role === 'assistant'
      ? existingMessages[existingMessages.length - 1]
      : undefined;
    let regenerationConflict = false;

    const userMessage: ChatMessage = {
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
      filter: contextFilter,
    };

    // A normal send adds a new user turn; regeneration keeps the existing
    // question in place and replaces only its answer placeholder.
    if (!regenerate) {
      setChats((prev) =>
        prev.map((c) =>
          c.id === targetChatId ? { ...c, messages: [...c.messages, userMessage] } : c
        )
      );
    }

    // Prepare placeholder assistant message
    const placeholderAssistant: ChatMessage = {
      role: 'assistant',
      content: '',
      created_at: new Date().toISOString(),
    };

    setChats((prev) =>
      prev.map((c) => {
        if (c.id !== targetChatId) return c;
        const messages = [...c.messages];
        if (regenerate && messages[messages.length - 1]?.role === 'assistant') {
          messages[messages.length - 1] = { ...messages[messages.length - 1], ...placeholderAssistant };
        } else {
          messages.push(placeholderAssistant);
        }
        return { ...c, messages };
      })
    );

    setIsStreaming(true);

    try {
      const response = await fetch('/api/v1/query/stream', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: text,
          session_id: targetChatId,
          regenerate,
          stream: profile?.stream,
          semester: profile?.sem,
          section: profile?.section,
          document_id: contextFilter?.document_id,
          file_name: contextFilter?.file_name,
          subject: contextFilter?.subject,
          module: contextFilter?.module,
          chapter_id: contextFilter?.chapter_id,
        }),
      });

      if (!response.ok) {
        // Surface the server's friendly detail (rate limits, auth, etc.)
        let detail = `Streaming failed (${response.status})`;
        try {
          const errData = await response.json();
          if (errData?.detail) detail = errData.detail;
        } catch {}
        throw new Error(detail);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No readable stream');

      const decoder = new TextDecoder();
      let accumulated = '';
      let streamSources: CitationSource[] = [];
      let streamErrorMsg: string | null = null;
      let buffer = '';
      let streamDone = false;

      while (!streamDone) {
        const { value, done } = await reader.read();
        if (done) {
          streamDone = true;
        }

        if (value) {
          buffer += decoder.decode(value, { stream: true });
        }
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6).trim();
            if (dataStr === '[DONE]') {
              streamDone = true;
              break;
            }
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.error) {
                if (parsed.regeneration_conflict) regenerationConflict = true;
                // Mid-stream server failure — show it instead of a blank bubble
                streamErrorMsg = `⚠️ ${parsed.error}`;
                setChats((prev) =>
                  prev.map((c) => {
                    if (c.id !== targetChatId) return c;
                    const msgs = [...c.messages];
                    const lastIdx = msgs.length - 1;
                    if (lastIdx >= 0) {
                      msgs[lastIdx] = { ...msgs[lastIdx], content: streamErrorMsg! };
                    }
                    return { ...c, messages: msgs };
                  })
                );
              } else if (parsed.type === 'session_name' && parsed.title) {
                const newTitle = parsed.title;
                const matchId = parsed.session_id || targetChatId;
                setChats((prev) =>
                  prev.map((c) =>
                    c.id === matchId || c.session_id === matchId || c.id === targetChatId
                      ? { ...c, title: newTitle }
                      : c
                  )
                );
              }
              if (parsed.sources && Array.isArray(parsed.sources)) {
                streamSources = parsed.sources;
                setChats((prev) =>
                  prev.map((c) => {
                    if (c.id !== targetChatId) return c;
                    const msgs = [...c.messages];
                    const lastIdx = msgs.length - 1;
                    if (lastIdx >= 0) {
                      msgs[lastIdx] = {
                        ...msgs[lastIdx],
                        id: parsed.message_id || msgs[lastIdx].id,
                        sources: streamSources.length > 0 ? streamSources : undefined,
                      };
                    }
                    return { ...c, messages: msgs };
                  })
                );
              }
              if (parsed.text) {
                accumulated += parsed.text;
                const cleanDisplay = accumulated
                  .replace(/<!--\s*SESSION_NAME:.*?(-->|$)/gis, '')
                  .trim();
                setChats((prev) =>
                  prev.map((c) => {
                    if (c.id !== targetChatId) return c;
                    const msgs = [...c.messages];
                    const lastIdx = msgs.length - 1;
                    if (lastIdx >= 0) {
                      msgs[lastIdx] = {
                        ...msgs[lastIdx],
                        content: cleanDisplay || accumulated,
                        sources: streamSources.length > 0 ? streamSources : undefined,
                      };
                    }
                    return { ...c, messages: msgs };
                  })
                );
              }
            } catch {}
          }
        }
      }

      // Flush any remaining buffer if stream ended without trailing newline
      if (buffer.trim()) {
        const remainingLines = buffer.split('\n');
        for (const line of remainingLines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6).trim();
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.type === 'session_name' && parsed.title) {
                const newTitle = parsed.title;
                const matchId = parsed.session_id || targetChatId;
                setChats((prev) =>
                  prev.map((c) =>
                    c.id === matchId || c.session_id === matchId || c.id === targetChatId
                      ? { ...c, title: newTitle }
                      : c
                  )
                );
              }
              if (parsed.sources && Array.isArray(parsed.sources)) {
                streamSources = parsed.sources;
              }
            } catch {}
          }
        }
      }

      const finalClean = accumulated
        .replace(/<!--\s*SESSION_NAME:.*?(-->|$)/gis, '')
        .trim();
      const finalContent = streamErrorMsg && !finalClean
        ? streamErrorMsg
        : finalClean || accumulated;
      setChats((prev) =>
        prev.map((c) => {
          if (c.id !== targetChatId) return c;
          const msgs = [...c.messages];
          const lastIdx = msgs.length - 1;
          if (lastIdx >= 0) {
            msgs[lastIdx] = regenerationConflict && previousAssistant
              ? previousAssistant
              : {
                  ...msgs[lastIdx],
                  content: finalContent,
                  sources: streamSources.length > 0 ? streamSources : undefined,
                };
          }
          return { ...c, messages: msgs };
        })
      );
    } catch (err: any) {
      console.error('Chat error:', err);
      setChats((prev) =>
        prev.map((c) => {
          if (c.id !== targetChatId) return c;
          const msgs = [...c.messages];
          const lastIdx = msgs.length - 1;
          if (lastIdx >= 0) {
            msgs[lastIdx] = regenerate && previousAssistant
              ? previousAssistant
              : {
                  ...msgs[lastIdx],
                  content: `⚠️ Sorry, I encountered an issue: ${err.message}. Please try asking again.`,
                };
          }
          return { ...c, messages: msgs };
        })
      );
    } finally {
      setIsStreaming(false);
    }
  };

  const handleRegenerate = useCallback(async () => {
    if (isStreaming) return;
    const chat = chats.find((c) => c.id === currentChatId);
    if (!chat) return;
    const msgs = chat.messages;
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;
    if (lastUserIdx !== msgs.length - 2 || msgs[msgs.length - 1]?.role !== 'assistant') return;
    const userMsg = msgs[lastUserIdx];
    // Keep the saved user turn and old answer in the transcript. The server
    // validates the latest turn and atomically replaces only that answer.
    await handleSendMessage(userMsg.content, userMsg.filter, { regenerate: true });
  }, [chats, currentChatId, isStreaming, handleSendMessage]);

  return (
    <ChatContext.Provider
      value={{
        chats,
        currentChatId,
        isStreaming,
        isInitialLoading,
        handleNewChat,
        handleSelectChat,
        handleSendMessage,
        handleRegenerate,
        exportChat,
        loadOlderMessages,
        handlePinChat,
        handleDeleteChat,
        initializeChats,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}

export function useChat() {
  const context = useContext(ChatContext);
  if (!context) {
    throw new Error('useChat must be used within a ChatProvider');
  }
  return context;
}
