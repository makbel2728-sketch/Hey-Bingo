import React, { useState } from 'react';
import { Volume2, Smartphone, Zap, Globe, User } from 'lucide-react';
import { UserProfile } from '../../types';
import { soundManager } from '../../utils/audio';

interface ProfileTabProps {
  user: UserProfile;
  botUsername?: string;
  lang: 'en' | 'am';
  callerAudio: boolean;
  onToggleCallerAudio: () => void;
  onToggleLang: () => void;
  onOpenWallet?: () => void;
}

export const ProfileTab: React.FC<ProfileTabProps> = ({
  user,
  lang,
  callerAudio,
  onToggleCallerAudio,
  onToggleLang,
}) => {
  const [vibration, setVibration] = useState(true);

  const isVerified = Boolean(user.phone && user.phoneVerified);

  return (
    <div className="space-y-4 pb-20 animate-fade-in">
      {/* Profile Header Card */}
      <div className="bg-[#1e293b] border border-slate-700/60 rounded-3xl p-5 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/10 rounded-full blur-2xl"></div>
        <div className="relative z-10 flex items-start space-x-4 mb-4">
          <div className="w-16 h-16 rounded-full bg-gradient-to-tr from-amber-400 via-amber-500 to-yellow-400 text-slate-950 flex items-center justify-center shadow-lg shrink-0 border-2 border-amber-300/60">
            <User className="w-8 h-8 text-slate-950 stroke-[2.5]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-black text-lg text-amber-400 flex items-center space-x-1.5 flex-wrap gap-y-1">
              <span className="truncate">{user.name}</span>
              {isVerified ? (
                <span
                  data-testid="profile-name-verified-badge"
                  className="bg-emerald-500/20 text-emerald-300 text-[10px] font-black px-1.5 py-0.5 rounded-md border border-emerald-500/40 shrink-0"
                >
                  ✓ {lang === 'am' ? 'የተረጋገጠ' : 'Verified'}
                </span>
              ) : (
                <span className="text-xs">⚔️</span>
              )}
            </div>
            {user.username && (
              <div className="text-xs text-slate-300 font-medium">@{user.username}</div>
            )}
            <div className="text-xs text-slate-400 font-mono mt-0.5">
              {isVerified ? (
                <div
                  data-testid="profile-phone-verified-row"
                  className="flex items-center space-x-1.5 flex-wrap mt-0.5"
                >
                  <span className="text-emerald-400 font-bold">📱 {user.phone}</span>
                  <span className="bg-emerald-500/20 text-emerald-300 text-[10px] font-black px-1.5 py-0.5 rounded-md border border-emerald-500/40">
                    ✓ {lang === 'am' ? 'ቋሚ ስልክ' : 'Permanent'}
                  </span>
                </div>
              ) : (
                <div className="flex items-center space-x-1.5 text-amber-400/90 font-medium mt-0.5">
                  <span>❌ {lang === 'am' ? 'ስልክ አልተመዘገበም' : 'Phone not verified'}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="bg-slate-900/85 rounded-2xl p-3 border border-slate-700/80 flex items-center justify-between">
          <div>
            <div className="text-[10px] text-slate-400 uppercase tracking-wider">
              {lang === 'am' ? 'ቀሪ ሂሳብ (Balance)' : 'Balance'}
            </div>
            <div className="text-xl font-black text-amber-400">{user.playWallet} BIRR</div>
          </div>
        </div>
      </div>

      {/* Settings */}
      <div className="bg-[#1e293b] border border-slate-700/60 rounded-3xl p-5 shadow-xl space-y-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          {lang === 'am' ? 'ማስተካከያዎች (Settings)' : 'Settings'}
        </h3>

        <div className="flex items-center justify-between py-1">
          <div className="flex items-center space-x-3">
            <Volume2 className="w-5 h-5 text-amber-400" />
            <span className="text-sm font-medium text-slate-200">
              {lang === 'am' ? 'የጠሪ ድምጽ (Caller Audio)' : 'Caller audio'}
            </span>
          </div>
          <button
            type="button"
            aria-label="Toggle Caller audio"
            aria-pressed={callerAudio}
            onClick={onToggleCallerAudio}
            className={`w-12 h-6 flex items-center rounded-full p-1 transition-colors duration-300 ${
              callerAudio ? 'bg-amber-500' : 'bg-slate-800'
            }`}
          >
            <div
              className={`bg-slate-950 w-4 h-4 rounded-full shadow-md transform transition-transform duration-300 ${
                callerAudio ? 'translate-x-6' : 'translate-x-0'
              }`}
            ></div>
          </button>
        </div>

        <div className="flex items-center justify-between py-1 border-t border-slate-700/60 pt-3">
          <div className="flex items-center space-x-3">
            <Smartphone className="w-5 h-5 text-amber-400" />
            <span className="text-sm font-medium text-slate-200">
              {lang === 'am' ? 'ጥሪ እና አሸናፊ ሲሆን ንዝረት (Vibration)' : 'Vibration on call & win'}
            </span>
          </div>
          <button
            onClick={() => {
              soundManager.playClick();
              setVibration(!vibration);
            }}
            className={`w-12 h-6 flex items-center rounded-full p-1 transition-colors duration-300 ${
              vibration ? 'bg-amber-500' : 'bg-slate-800'
            }`}
          >
            <div
              className={`bg-slate-950 w-4 h-4 rounded-full shadow-md transform transition-transform duration-300 ${
                vibration ? 'translate-x-6' : 'translate-x-0'
              }`}
            ></div>
          </button>
        </div>

        <div className="flex items-center justify-between py-1 border-t border-slate-700/60 pt-3">
          <div className="flex items-center space-x-3">
            <Zap className="w-5 h-5 text-amber-400" />
            <div>
              <span className="text-sm font-medium text-slate-200 block">
                {lang === 'am' ? 'ራሱን የሚሞላ (Auto-marking)' : 'Auto-marking'}
              </span>
              <span className="text-[10px] text-amber-400 uppercase font-bold">
                {lang === 'am' ? 'ሁልጊዜ ክፍት ነው' : 'ALWAYS ON'}
              </span>
            </div>
          </div>
          <div className="w-12 h-6 flex items-center rounded-full p-1 bg-amber-500 opacity-85 cursor-not-allowed">
            <div className="bg-slate-950 w-4 h-4 rounded-full shadow-md translate-x-6"></div>
          </div>
        </div>

        <div className="flex items-center justify-between py-1 border-t border-slate-700/60 pt-3">
          <div className="flex items-center space-x-3">
            <Globe className="w-5 h-5 text-amber-400" />
            <span className="text-sm font-medium text-slate-200">
              {lang === 'am' ? 'ቋንቋ (Language)' : 'Language'}
            </span>
          </div>
          <div className="flex items-center space-x-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              onClick={() => {
                soundManager.playClick();
                if (lang === 'am') onToggleLang();
              }}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                lang === 'en' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
              }`}
            >
              EN
            </button>
            <button
              onClick={() => {
                soundManager.playClick();
                if (lang === 'en') onToggleLang();
              }}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                lang === 'am' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
              }`}
            >
              አማ
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
