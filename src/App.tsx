/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { BrowserRouter, Route, Routes, Link, useLocation } from "react-router-dom";
import { useState, useEffect } from "react";
import Home from "./pages/Home";
import StudyTracker from "./pages/StudyTracker";
import PacerPage from "./pages/Pacer";
import NBMECalculator from "./pages/NBMECalculator";
import ScorePredictor from "./pages/ScorePredictor";
import FlashcardsUnifiedHub from "./pages/FlashcardsUnifiedHub";
import QuestionsHub from "./pages/QuestionsHub";
import StudyNotebooksHub from "./pages/StudyNotebooksHub";
import ExtensionDownload from "./pages/ExtensionDownload";
import StudyDesk from "./pages/StudyDesk";
import RemoteControl from "./pages/RemoteControl";
import AudioMarkdownRunner from "./pages/AudioMarkdownRunner";
import { TopBarTimer } from "./components/TopBarTimer";
import { ChevronLeft, Palette, Menu, Archive, Smartphone, Headphones } from "lucide-react";
import { Sidebar } from "./components/Sidebar";
import { ThemeSelector, themes } from "./components/ThemeSelector";
import { AuthProvider } from "./contexts/AuthContext";
import { UserAuthWidget } from "./components/UserAuthWidget";
import { useQBankSync } from "./hooks/useQBankSync";
import { useGlobalUndoRedo } from "./cardblocks/hooks/useGlobalUndoRedo";
import { GlobalImageManager } from "./components/GlobalImageManager";
import { FullBackupRestoreModal } from "./components/FullBackupRestoreModal";

function AppContent() {
  const location = useLocation();
  const isHome = location.pathname === "/";
  
  // Sincronização global contínua de questões e flashcards da extensão
  useQBankSync();

  // Suporte global a Ctrl+Z e Ctrl+Shift+Z / Ctrl+Y para desfazer e refazer edições
  useGlobalUndoRedo();
  
  const [activeTheme, setActiveTheme] = useState(() => {
    const saved = localStorage.getItem('app-theme-id');
    return themes.find(t => t.id === saved) || themes.find(t => t.id === 'dark-default');
  });
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [backupDefaultTab, setBackupDefaultTab] = useState<'backup' | 'restore'>('backup');

  useEffect(() => {
    const handleOpenBackup = (e: any) => {
      if (e.detail?.tab) {
        setBackupDefaultTab(e.detail.tab);
      } else {
        setBackupDefaultTab('backup');
      }
      setIsBackupModalOpen(true);
    };

    window.addEventListener('open-full-backup-modal', handleOpenBackup);
    return () => window.removeEventListener('open-full-backup-modal', handleOpenBackup);
  }, []);

  useEffect(() => {
    // Reset all theme classes first
    document.documentElement.className = '';
    document.body.className = '';
    // Add current theme class(es)
    if (activeTheme.class) {
      const classes = activeTheme.class.split(' ');
      classes.forEach(c => {
        document.documentElement.classList.add(c);
        document.body.classList.add(c);
      });
    }
    localStorage.setItem('app-theme-id', activeTheme.id);
  }, [activeTheme]);

  return (
    <div className="min-h-screen bg-brand-bg-light dark:bg-brand-bg-dark flex flex-col font-sans transition-colors duration-200">
      <GlobalImageManager />
      <Sidebar 
        isOpen={isSidebarOpen} 
        onClose={() => setIsSidebarOpen(false)} 
        onOpenBackup={(tab) => {
          setBackupDefaultTab(tab || 'backup');
          setIsBackupModalOpen(true);
        }}
      />
      <ThemeSelector 
        isOpen={isThemeModalOpen} 
        onClose={() => setIsThemeModalOpen(false)} 
        currentTheme={activeTheme} 
        onSelectTheme={setActiveTheme} 
      />
      <FullBackupRestoreModal
        isOpen={isBackupModalOpen}
        onClose={() => setIsBackupModalOpen(false)}
        defaultTab={backupDefaultTab}
      />
      
      {/* Top Bar */}
      <header className="bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 sticky top-0 z-40 h-14 flex items-center justify-between px-4 sm:px-6 transition-colors duration-200">
        <div className="flex items-center gap-2 sm:gap-4">
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="p-1.5 rounded-md text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors mr-1 sm:mr-0 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          {!isHome && (
            <Link to="/" className="hidden sm:block p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md text-gray-500 dark:text-gray-400 transition-colors">
              <ChevronLeft className="w-5 h-5" />
            </Link>
          )}
          <Link to="/" className="flex items-baseline gap-2 font-bold text-gray-900 dark:text-white text-lg">
            USMLE Study Tools
            <span className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider hidden sm:inline">By Breno, MD</span>
          </Link>
        </div>
        
        <div className="flex items-center gap-2 sm:gap-3">
          <TopBarTimer />
          <Link
            to="/audio-quiz"
            className="p-2 rounded-full text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 transition-colors"
            title="Áudio Quiz (.MD) & Modo Corrida (VR-Box)"
          >
            <Headphones className="w-4 h-4" />
          </Link>
          <Link
            to="/remote"
            className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors"
            title="Controle Remoto Mobile (QR Code) & TTS Bilíngue"
          >
            <Smartphone className="w-4 h-4" />
          </Link>
          <button 
            onClick={() => {
              setBackupDefaultTab('backup');
              setIsBackupModalOpen(true);
            }}
            className="p-2 rounded-full text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
            title="Backup & Restauração Completa (.usmlebak)"
          >
            <Archive className="w-4 h-4" />
          </button>
          <button 
            onClick={() => setIsThemeModalOpen(true)}
            className="p-2 rounded-full text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
            title="Temas e Aparência"
          >
            <Palette className="w-4 h-4" />
          </button>
          <UserAuthWidget />
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex flex-col">
        <Routes>
          <Route
            path="/"
            element={
              new URLSearchParams(location.search).get("room") ? <RemoteControl /> : <Home />
            }
          />
          <Route path="/desk" element={<StudyDesk />} />
          <Route path="/mesa" element={<StudyDesk />} />
          <Route path="/mesa-de-estudos" element={<StudyDesk />} />
          <Route path="/tracker" element={<StudyTracker />} />
          <Route path="/pacer" element={<PacerPage />} />
          <Route path="/calculator" element={<NBMECalculator />} />
          <Route path="/predictor" element={<ScorePredictor />} />
          <Route path="/browse/*" element={<FlashcardsUnifiedHub />} />
          <Route path="/browse" element={<FlashcardsUnifiedHub />} />
          <Route path="/heatmap" element={<StudyTracker initialTab="heatmap" />} />
          <Route path="/dashboard" element={<StudyTracker initialTab="heatmap" />} />
          <Route path="/flashcards/*" element={<FlashcardsUnifiedHub />} />
          <Route path="/flashcards" element={<FlashcardsUnifiedHub />} />
          <Route path="/questions/*" element={<QuestionsHub />} />
          <Route path="/questions" element={<QuestionsHub />} />
          <Route path="/questoes" element={<QuestionsHub />} />
          <Route path="/notebooks/*" element={<StudyNotebooksHub />} />
          <Route path="/notebooks" element={<StudyNotebooksHub />} />
          <Route path="/cadernos/*" element={<StudyNotebooksHub />} />
          <Route path="/cadernos" element={<StudyNotebooksHub />} />
          <Route path="/notes/*" element={<StudyNotebooksHub />} />
          <Route path="/notes" element={<StudyNotebooksHub />} />
          <Route path="/remote" element={<RemoteControl />} />
          <Route path="/controle" element={<RemoteControl />} />
          <Route path="/audio-quiz" element={<AudioMarkdownRunner />} />
          <Route path="/corrida" element={<AudioMarkdownRunner />} />
          <Route path="/extensao" element={<ExtensionDownload />} />
        </Routes>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </BrowserRouter>
  );
}
