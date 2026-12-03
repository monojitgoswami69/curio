'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useStudentAuth } from '@/context/StudentAuthContext';
import { useChat } from '@/context/ChatContext';
import { api } from '@/lib/client/api';
import ProfileModal from '../profile/ProfileModal';
import { Bell, Search, X, ClipboardList, BookOpen, MessageCircle } from 'lucide-react';

interface TopAppBarProps {
  title?: string;
}

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
  created_at: string;
}

export function TopAppBar({ title }: TopAppBarProps = {}) {
  const router = useRouter();
  const { user, logout } = useStudentAuth();
  const { chats, handleSelectChat } = useChat();
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isBellOpen, setIsBellOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [unread, setUnread] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isSearchExpanded && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isSearchExpanded]);

  // Notifications: load + light polling
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await api.notifications.list();
        if (!cancelled) {
          setNotifications(res.notifications || []);
          setUnread(res.unread || 0);
        }
      } catch {}
    };
    load();
    const interval = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setIsBellOpen(false);
      }
    };
    if (isMenuOpen || isBellOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isMenuOpen, isBellOpen]);

  const searchResults =
    searchQuery.trim().length > 0
      ? chats
          .filter((c) => (c.title || '').toLowerCase().includes(searchQuery.trim().toLowerCase()))
          .slice(0, 6)
      : [];

  const goToChat = (chatId: string) => {
    handleSelectChat(chatId);
    router.push('/chat');
    setSearchQuery('');
    setIsSearchExpanded(false);
  };

  const handleBellClick = async () => {
    const opening = !isBellOpen;
    setIsBellOpen(opening);
    if (opening && unread > 0) {
      try {
        await api.notifications.markRead({ all: true });
        setUnread(0);
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      } catch {}
    }
  };

  const notifIcon = (type: string) => {
    if (type === 'assignment_published') return <ClipboardList className="w-4 h-4 text-indigo-600" />;
    if (type === 'document_ready') return <BookOpen className="w-4 h-4 text-emerald-600" />;
    if (type === 'document_failed') return <X className="w-4 h-4 text-rose-600" />;
    return <MessageCircle className="w-4 h-4 text-slate-500" />;
  };

  return (
    <>
      <header className="flex justify-between items-center px-8 py-4 w-full bg-[#f1f5f9]/80 backdrop-blur-md sticky top-0 z-40 flex-shrink-0">
        <div className="flex flex-col">
          <h1 className="text-xl font-semibold text-slate-900 font-body tracking-wide">
            Siksha Saathi
          </h1>
        </div>
        <div className="flex items-center gap-3">
          {/* Chat search (now wired: filters sessions by title) */}
          <div className="flex items-center">
            <button
              type="button"
              aria-label="Search chats"
              onClick={() => setIsSearchExpanded((prev) => !prev)}
              className={`p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 rounded-full transition-all duration-300 cursor-pointer flex items-center justify-center ${
                isSearchExpanded ? 'translate-x-0' : 'translate-x-3'
              }`}
            >
              <Search className="w-5 h-5" />
            </button>
            <div
              className={`ml-2 relative overflow-visible transition-all duration-300 ease-in-out ${
                isSearchExpanded ? 'w-64 opacity-100' : 'w-0 opacity-0'
              }`}
            >
              <input
                ref={inputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats…"
                onBlur={() => !searchQuery && setIsSearchExpanded(false)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setIsSearchExpanded(false);
                }}
                className="w-full bg-transparent border-0 border-b border-slate-400 focus:border-slate-600 text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none pb-1 font-chat"
              />
              {searchQuery.trim() && (
                <div className="absolute top-9 left-0 right-0 bg-white rounded-xl shadow-lg border border-slate-200 z-50 overflow-hidden">
                  {searchResults.length === 0 ? (
                    <div className="px-4 py-3 text-xs text-slate-400">No chats match "{searchQuery.trim()}"</div>
                  ) : (
                    searchResults.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => goToChat(c.id)}
                        className="w-full text-left px-4 py-2.5 text-sm text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer truncate"
                      >
                        <MessageCircle className="w-3.5 h-3.5 inline mr-2 text-slate-400" />
                        {c.title || 'Untitled chat'}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Notifications bell */}
          <div ref={bellRef} className="relative">
            <button
              type="button"
              aria-label="Notifications"
              onClick={handleBellClick}
              className="relative p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 rounded-full transition-colors cursor-pointer flex items-center justify-center"
            >
              <Bell className="w-5 h-5" />
              {unread > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
                  {unread > 9 ? '9+' : unread}
                </span>
              )}
            </button>
            {isBellOpen && (
              <div className="absolute top-11 right-0 w-80 bg-white rounded-xl shadow-lg border border-slate-200 z-50 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-100 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Notifications
                </div>
                {notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-slate-400">
                    Nothing yet — assignments and new material will appear here.
                  </div>
                ) : (
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.map((n) => (
                      <button
                        key={n.id}
                        onClick={() => {
                          setIsBellOpen(false);
                          if (n.link) router.push(n.link);
                        }}
                        className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors cursor-pointer ${
                          !n.read ? 'bg-blue-50/40' : ''
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <div className="mt-0.5">{notifIcon(n.type)}</div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-800">{n.title}</div>
                            {n.body && <div className="text-xs text-slate-500 truncate">{n.body}</div>}
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              {new Date(n.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                            </div>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            className="p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 rounded-full transition-colors active:scale-95 duration-200 cursor-pointer flex items-center justify-center"
          >
            <span className="material-symbols-outlined text-[24px]">person</span>
          </button>

          {/* Dropdown Menu */}
          {isMenuOpen && (
            <div
              ref={menuRef}
              className="absolute top-16 right-8 bg-white rounded-lg shadow-lg border border-slate-200 overflow-hidden z-50 w-40 animate-in fade-in zoom-in-95 duration-150 font-body"
            >
              <button
                onClick={() => {
                  setProfileModalOpen(true);
                  setIsMenuOpen(false);
                }}
                className="w-full px-4 py-3 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-3 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">person</span>
                <span className="text-sm font-medium">Profile</span>
              </button>
              <div className="border-t border-slate-100"></div>
              <button
                onClick={() => {
                  logout();
                  setIsMenuOpen(false);
                }}
                className="w-full px-4 py-3 text-left text-red-600 hover:bg-red-50 flex items-center gap-3 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">logout</span>
                <span className="text-sm font-medium">Log out</span>
              </button>
            </div>
          )}
        </div>

        {/* Profile Modal */}
        <ProfileModal
          isOpen={profileModalOpen}
          onClose={() => setProfileModalOpen(false)}
        />
      </header>
    </>
  );
}

export default TopAppBar;
