import React from 'react';
import { Trophy, Crown } from 'lucide-react';
import { LeaderboardUser } from '../../types';

interface RanksTabProps {
  leaderboard: LeaderboardUser[];
  lang: 'en' | 'am';
}

export const RanksTab: React.FC<RanksTabProps> = ({ leaderboard, lang }) => {
  return (
    <div className="space-y-4 pb-20 animate-fade-in">
      {/* Header */}
      <div className="text-center py-3 bg-gradient-to-b from-amber-500/10 to-transparent rounded-2xl border border-amber-500/20">
        <div className="inline-flex p-3 rounded-2xl bg-amber-500/20 text-amber-400 mb-2 shadow-lg">
          <Trophy className="w-8 h-8" />
        </div>
        <h2 className="text-lg font-black text-amber-400">
          {lang === 'am' ? 'አሸናፊዎች (Champions)' : 'Champions'}
        </h2>
      </div>

      {leaderboard.length === 0 ? (
        <div className="text-center py-12 bg-[#1e293b] rounded-3xl border border-slate-700/60 p-6 space-y-3 shadow-xl">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-400 flex items-center justify-center mx-auto border border-amber-500/20">
            <Trophy className="w-6 h-6" />
          </div>
          <div className="font-bold text-sm text-slate-200">
            {lang === 'am' ? 'ምንም አሸናፊዎች የሉም' : 'No Champions Recorded Yet'}
          </div>
          <p className="text-xs text-slate-400">
            {lang === 'am' ? 'ጨዋታዎችን አሸንፈው ስምዎን በደረጃ ሰንጠረዥ ያስፍሩ!' : 'Win games to record your wins on the leaderboard.'}
          </p>
        </div>
      ) : (
        <>
          {/* Top 3 Podium */}
          <div className="grid grid-cols-3 gap-2 pt-2">
            {leaderboard.slice(0, 3).map((user, idx) => {
              const podiumStyles = [
                'order-2 bg-gradient-to-b from-amber-500/20 to-[#1e293b] border-amber-500/40 -translate-y-2',
                'order-1 bg-gradient-to-b from-slate-800 to-[#1e293b] border-slate-700',
                'order-3 bg-gradient-to-b from-amber-700/20 to-[#1e293b] border-amber-700/40 translate-y-2',
              ];
              const rankColors = ['text-amber-400', 'text-slate-300', 'text-amber-600'];

              return (
                <div
                  key={idx}
                  className={`flex flex-col items-center p-3 rounded-2xl border text-center ${podiumStyles[idx]} relative shadow-xl`}
                >
                  {idx === 0 && (
                    <div className="absolute -top-3 bg-amber-500 text-slate-950 p-1 rounded-full shadow-md">
                      <Crown className="w-4 h-4 fill-slate-950" />
                    </div>
                  )}
                  <div className="w-12 h-12 rounded-full bg-slate-800 border-2 border-amber-500 flex items-center justify-center text-lg font-bold mb-2 shadow">
                    {user.avatar}
                  </div>
                  <div className="text-xs font-bold text-slate-200 truncate w-full">{user.name}</div>
                  <div className={`text-xs font-black ${rankColors[idx]} mt-1`}>
                    {user.wonAmount} Birr
                  </div>
                </div>
              );
            })}
          </div>

          {/* Full Leaderboard List */}
          <div className="space-y-2 pt-2">
            {leaderboard.map((user) => (
              <div
                key={user.rank}
                className="flex items-center justify-between bg-[#1e293b] border border-slate-700/60 p-3.5 rounded-2xl shadow-md hover:border-slate-600 transition-all"
              >
                <div className="flex items-center space-x-3">
                  <div
                    className={`w-8 h-8 rounded-xl font-black text-xs flex items-center justify-center ${
                      user.rank === 1
                        ? 'bg-amber-500 text-slate-950'
                        : user.rank === 2
                        ? 'bg-slate-300 text-slate-950'
                        : user.rank === 3
                        ? 'bg-amber-700 text-slate-100'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    #{user.rank}
                  </div>
                  <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center text-sm">
                    {user.avatar}
                  </div>
                  <div>
                    <div className="font-bold text-sm text-slate-200">{user.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {user.gamesPlayed} {lang === 'am' ? 'ጨዋታዎች ተጫውቷል' : 'games played'}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-black text-amber-400">{user.wonAmount} Birr</div>
                  <div className="text-[10px] text-emerald-400 font-semibold">
                    {lang === 'am' ? 'ዛሬ ያሸነፈው' : 'Won Today'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
