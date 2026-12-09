import React, { useState, useRef, useEffect } from 'react';
import {
  Send,
  Bot,
  Play,
  Wallet,
  Users,
  ShieldCheck,
  ArrowDownRight,
  ArrowUpRight,
  PhoneCall,
  HelpCircle,
  Coins,
  CheckCircle2,
  Copy,
  ExternalLink,
} from 'lucide-react';
import { TabType, UserProfile } from '../types';
import { buildTelegramInviteLink } from '../utils/botFlow';

interface BotSimulatorProps {
  user: UserProfile;
  onLaunchMiniApp: (tab?: TabType) => void;
  onSimulateDeposit?: (amount: number) => void;
  onSimulateInvite?: () => void;
  onSimulatePhoneVerify?: (phone: string) => void;
}

interface MessageItem {
  id: string;
  sender: 'bot' | 'user';
  text: string;
  time: string;
  actions?: Array<{
    label: string;
    action: () => void;
    icon?: React.ReactNode;
    primary?: boolean;
  }>;
}

export const BotSimulator: React.FC<BotSimulatorProps> = ({
  user,
  onLaunchMiniApp,
  onSimulateDeposit,
  onSimulateInvite,
  onSimulatePhoneVerify,
}) => {
  const [messages, setMessages] = useState<MessageItem[]>([
    {
      id: 'welcome-1',
      sender: 'bot',
      text: `ሰላም ${user.name}! 👋\n\nወደ **ሄይ ቢንጎ ቦት (@Shega_bingo1_bot)** በደህና መጡ! 🎲\n\nበብር የሚጫወቱበት፣ በየቀኑ በሺዎች የሚቆጠር ብር የሚያሸንፉበት ምርጡ የኢትዮጵያ ቴሌግራም ቢንጎ!\n\n🎁 የ 10 ብር የእንኳን ደህና መጡ ቦነስ ተሰጥቶዎታል!`,
      time: '2:18 PM',
      actions: [
        {
          label: '🎮 Play Hey Bingo (ሄይ ቢንጎ)',
          action: () => onLaunchMiniApp('play'),
          icon: <Play className="w-4 h-4 fill-slate-950" />,
          primary: true,
        },
      ],
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages]);

  const getTimeStr = () =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const handleCommand = (cmd: string) => {
    const timeStr = getTimeStr();
    const userMsg: MessageItem = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: cmd,
      time: timeStr,
    };
    setMessages((prev) => [...prev, userMsg]);

    const lower = cmd.toLowerCase().trim();

    setTimeout(() => {
      let botMsg: MessageItem;
      const botTime = getTimeStr();

      if (lower.includes('deposit') || lower.includes('ገቢ') || lower.includes('ገንዘብ አስገባ')) {
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `💳 **የገንዘብ ማስገቢያ (Deposit Instructions)**\n\n📱 **Telebirr ቁጥር:** \`0910961881\`\n👤 **ስም:** Makbel Maregu\n💵 **አነስተኛ ገቢ:** 10 ብር\n\n**የአከፋፈል ቅደም ተከተል:**\n1. በቴሌብር ወደ ላይኛው ቁጥር ገንዘቡን ይላኩ።\n2. የደረሰዎትን Transaction ID ወይም SMS ይቅዱ።\n3. ከታች ያለውን **«ገንዘብ አስገባ (Deposit)»** አዝራር ተጭነው ያስገቡ። ወዲያውኑ ይረጋገጣል!`,
          time: botTime,
          actions: [
            {
              label: '💳 በ Mini App ገንዘብ አስገባ (Deposit)',
              action: () => onLaunchMiniApp('wallet'),
              icon: <ArrowDownRight className="w-4 h-4" />,
              primary: true,
            },
          ],
        };
      } else if (lower.includes('withdraw') || lower.includes('ወጪ') || lower.includes('ገንዘብ አውጣ')) {
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `💸 **የገንዘብ ማውጫ (Withdrawal)**\n\n💵 **አነስተኛ ወጪ:** 100 ብር\n📱 **የማውጫ መንገዶች:** Telebirr እና CBE (ንግድ ባንክ)\n\n💰 **የእርስዎ Play Wallet:** ${user.playWallet} Birr\n\nማስታወሻ: የጠየቁት ገንዘብ ከ Play Wallet ላይ ወዲያውኑ ይቀነሳል፤ አድሚኑ ሲያረጋግጥ በቴሌብር ወይም በባንክ ይላክልዎታል!`,
          time: botTime,
          actions: [
            {
              label: '💸 በ Mini App ገንዘብ አውጣ (Withdraw)',
              action: () => onLaunchMiniApp('wallet'),
              icon: <ArrowUpRight className="w-4 h-4" />,
              primary: true,
            },
          ],
        };
      } else if (lower.includes('register') || lower.includes('መመዝገቢያ') || lower.includes('ስልክ')) {
        if (user.phoneVerified && user.phone) {
          botMsg = {
            id: `b-${Date.now()}`,
            sender: 'bot',
            text: `✅ **ምዝገባዎ አስቀድሞ ተረጋግጧል!**\n\n👤 **ስም:** ${user.name}\n📱 **ስልክ:** ${user.phone}\n🆔 **Telegram ID:** ${user.id}\n\nአሁን በቀጥታ ሸጋ ቢንጎን መጫወት ይችላሉ!`,
            time: botTime,
            actions: [
              {
                label: '🎮 ጨዋታ ጀምር (Play Bingo)',
                action: () => onLaunchMiniApp('play'),
                icon: <Play className="w-4 h-4 fill-slate-950" />,
                primary: true,
              },
            ],
          };
        } else {
          botMsg = {
            id: `b-${Date.now()}`,
            sender: 'bot',
            text: `📱 **ስልክ መመዝገቢያ (Register)**\n\nወደ ሸጋ ቢንጎ ለመግባት እና 15 ብር ቦነስ ለማግኘት ስልክ ቁጥርዎን ያጋሩ። ስልክዎ እና የቴሌግራም ስምዎ በቋሚነት ይመዘገባሉ።`,
            time: botTime,
            actions: [
              {
                label: '📱 ስልክዎን ያጋሩ (Share Phone)',
                action: () => {
                  if (onSimulatePhoneVerify) {
                    onSimulatePhoneVerify('+251910961881');
                  }
                  onLaunchMiniApp('play');
                },
                icon: <PhoneCall className="w-4 h-4" />,
                primary: true,
              },
            ],
          };
        }
      } else if (lower.includes('invite') || lower.includes('ጋብዝ') || lower.includes('ሪፈራል')) {
        const link = buildTelegramInviteLink(user.inviteCode);
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `👥 **ጓደኛዎን ጋብዘው በነፃ ብር ያግኙ!**\n\n🎁 እያንዳንዱ ጓደኛዎ ሲቀላቀል **10 ብር** ቦነስ ያገኛል — ለእርስዎም **5 ብር** ወደ መጫወቻ ሂሳብዎ ይገባል!\n\n🔗 **የእርስዎ መጋበዣ ሊንክ:**\n\`${link}\`\n\n👥 የተጋበዙ: ${user.friendsJoined} | 💰 የተገኘ: ${user.earnedFromRefs} Birr`,
          time: botTime,
          actions: [
            {
              label: '📋 ሊንኩን ቅዳ (Copy Link)',
              action: () => {
                navigator.clipboard.writeText(link).catch(() => {});
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 2000);
              },
              icon: copiedLink ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />,
            },
            {
              label: '👤 ፕሮፋይል ይመልከቱ',
              action: () => onLaunchMiniApp('profile'),
              icon: <ExternalLink className="w-4 h-4" />,
            },
          ],
        };
      } else if (lower.includes('balance') || lower.includes('ቀሪ') || lower.includes('ሂሳብ') || lower.includes('ዋሌት')) {
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `💰 **የእርስዎ ቀሪ ሂሳብ (Wallet Balance)**\n\n💵 **ዋና ሂሳብ (Main Wallet):** ${user.mainWallet} Birr\n🎲 **የመጫወቻ ሂሳብ (Play Wallet):** ${user.playWallet} Birr\n🎁 **በሪፈራል የተገኘ:** ${user.earnedFromRefs} Birr`,
          time: botTime,
          actions: [
            {
              label: '🎮 ጨዋታ ጀምር',
              action: () => onLaunchMiniApp('play'),
              primary: true,
            },
            {
              label: '💳 ዋሌት ክፈት',
              action: () => onLaunchMiniApp('wallet'),
            },
          ],
        };
      } else if (lower.includes('help') || lower.includes('እርዳታ') || lower.includes('ደንብ') || lower.includes('ህግ')) {
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `ℹ️ **ሸጋ ቢንጎን እንዴት መጫወት ይቻላል? (Rules)**\n\n1️⃣ **መደብ ይምረጡ:** በ 10 ብር ወይም በ 20 ብር ክፍል ይግቡ።\n2️⃣ **ካርቴላ ይምረጡ:** በ 30 ሰከንድ ውስጥ እስከ 2 ካርቴላ ይምረጡ (የተያዘ ካርቴላ በቀይ ይታያል)።\n3️⃣ **ቁጥሮች ይጠራሉ:** ከ 1 እስከ 75 ቁጥሮች በድምጽ ሲጠሩ ካርቴላዎ ላይ በራሱ ይመረጣል (Auto-marking)።\n4️⃣ **ቢንጎ ይበሉ:** የካርቴላዎ 5 ቁጥሮች በአንድ መስመር (አግድም፣ ቁመት ወይም ሰያፍ) ሲዘጉ ወዲያውኑ **BINGO!** ቁልፍን ይጫኑና ፖቱን በሙሉ ያሸንፉ! 🏆`,
          time: botTime,
          actions: [
            {
              label: '🎮 አሁኑኑ ተጫወት',
              action: () => onLaunchMiniApp('play'),
              primary: true,
            },
          ],
        };
      } else {
        botMsg = {
          id: `b-${Date.now()}`,
          sender: 'bot',
          text: `ሰላም ${user.name}! 👋 ከታች ያሉትን የሜኑ ቁልፎች በመጠቀም ጨዋታ መጀመር፣ ገንዘብ ማስገባት ወይም ማውጣት ይችላሉ።`,
          time: botTime,
          actions: [
            {
              label: '🎮 Play Hey Bingo (ሄይ ቢንጎ)',
              action: () => onLaunchMiniApp('play'),
              primary: true,
            },
          ],
        };
      }

      setMessages((prev) => [...prev, botMsg]);
    }, 450);
  };

  const handleSendInput = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inputText.trim()) return;
    const txt = inputText.trim();
    setInputText('');
    handleCommand(txt);
  };

  return (
    <div className="flex flex-col h-full w-full bg-gradient-to-b from-[#0f172a] via-[#111827] to-[#090d16] text-slate-100 shadow-2xl relative select-none">
      {/* Telegram Chat Header */}
      <div className="bg-[#1e293b] border-b border-slate-700/60 px-4 py-3 flex items-center justify-between shadow-md shrink-0 z-20">
        <div className="flex items-center space-x-3">
          <div className="relative">
            <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-amber-500 to-yellow-300 flex items-center justify-center text-slate-950 font-black shadow-lg">
              <Bot className="w-6 h-6" />
            </div>
            <div className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-500 rounded-full border-2 border-slate-900"></div>
          </div>
          <div>
            <div className="font-black text-amber-400 flex items-center space-x-1.5 text-sm">
              <span>Hey Bingo Bot</span>
              <ShieldCheck className="w-4 h-4 text-blue-400 fill-blue-400/20" />
            </div>
            <div className="text-[11px] text-slate-400 font-medium">@Shega_bingo1_bot • online</div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onLaunchMiniApp('play')}
          className="bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-1.5 rounded-xl font-black text-xs flex items-center space-x-1.5 shadow-lg shadow-amber-500/20 active:scale-95 transition-all"
        >
          <Play className="w-3.5 h-3.5 fill-slate-950" />
          <span>Open Mini App</span>
        </button>
      </div>

      {/* Chat Messages area */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto no-scrollbar p-3 space-y-3 z-10"
      >
        <div className="text-center my-1">
          <span className="bg-slate-800/80 text-slate-400 text-[11px] px-3 py-0.5 rounded-full border border-slate-700">
            Today
          </span>
        </div>

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-xs shadow-md whitespace-pre-line relative leading-relaxed ${
                msg.sender === 'user'
                  ? 'bg-amber-500 text-slate-950 font-bold rounded-br-none shadow-amber-500/20'
                  : 'bg-[#1e293b] text-slate-100 rounded-bl-none border border-slate-700/60 shadow-lg'
              }`}
            >
              {msg.text}
              <div
                className={`text-[9px] mt-1 text-right font-medium ${
                  msg.sender === 'user' ? 'text-slate-800' : 'text-slate-400'
                }`}
              >
                {msg.time}
              </div>
            </div>

            {/* Inline Action Buttons inside Bot Message */}
            {msg.sender === 'bot' && msg.actions && msg.actions.length > 0 && (
              <div className="mt-2 space-y-1.5 w-full max-w-[88%]">
                {msg.actions.map((act, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={act.action}
                    className={`w-full py-2.5 px-3 rounded-xl font-black text-xs flex items-center justify-center space-x-1.5 shadow-md active:scale-98 transition-all ${
                      act.primary
                        ? 'bg-gradient-to-r from-amber-400 to-yellow-400 hover:from-amber-300 hover:to-yellow-300 text-slate-950 shadow-amber-400/25'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                    }`}
                  >
                    {act.icon}
                    <span>{act.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Telegram Persistent Menu Keyboard (Reply Keyboard) */}
      <div className="bg-[#1e293b] border-t border-slate-700/60 p-2.5 shadow-2xl z-20 space-y-1.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-amber-400/80 px-1 flex items-center justify-between">
          <span>Telegram Bot Menu</span>
          <span className="text-slate-400">@Shega_bingo1_bot</span>
        </div>

        {/* Big Launch Mini App Button */}
        <button
          type="button"
          onClick={() => onLaunchMiniApp('play')}
          className="w-full bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 hover:from-amber-300 hover:to-yellow-300 text-slate-950 font-black py-2.5 px-3 rounded-xl flex items-center justify-center space-x-2 text-xs shadow-lg shadow-amber-400/30 active:scale-98 transition-all"
        >
          <Play className="w-4 h-4 fill-slate-950" />
          <span>🎮 Play Hey Bingo (ሄይ ቢንጎ)</span>
        </button>

        {/* 2-Column Action Buttons: Deposit & Withdraw */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => handleCommand('💳 Deposit (ገንዘብ አስገባ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <ArrowDownRight className="w-3.5 h-3.5 text-emerald-400" />
            <span className="truncate">💳 Deposit (ገቢ)</span>
          </button>

          <button
            type="button"
            onClick={() => handleCommand('💸 Withdraw (ገንዘብ አውጣ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <ArrowUpRight className="w-3.5 h-3.5 text-amber-400" />
            <span className="truncate">💸 Withdraw (ወጪ)</span>
          </button>
        </div>

        {/* 2-Column Action Buttons: Register & Invite */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => handleCommand('📱 Register (ስልክ መመዝገቢያ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <PhoneCall className="w-3.5 h-3.5 text-cyan-400" />
            <span className="truncate">📱 Register (ስልክ)</span>
          </button>

          <button
            type="button"
            onClick={() => handleCommand('👥 Invite (ጓደኛ ጋብዝ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <Users className="w-3.5 h-3.5 text-purple-400" />
            <span className="truncate">👥 Invite (ጋብዝ)</span>
          </button>
        </div>

        {/* 2-Column Action Buttons: Balance & Help */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => handleCommand('💰 Balance (ቀሪ ሂሳብ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <Coins className="w-3.5 h-3.5 text-yellow-400" />
            <span className="truncate">💰 Balance (ሂሳብ)</span>
          </button>

          <button
            type="button"
            onClick={() => handleCommand('ℹ️ Help (ደንብና እርዳታ)')}
            className="bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold py-2 px-2.5 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm active:scale-95 transition-all"
          >
            <HelpCircle className="w-3.5 h-3.5 text-blue-400" />
            <span className="truncate">ℹ️ Help (እርዳታ)</span>
          </button>
        </div>

        {/* Text Input Row */}
        <form onSubmit={handleSendInput} className="flex items-center space-x-1.5 pt-1">
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="Type a command or message..."
            className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
          />
          <button
            type="submit"
            className="bg-amber-500 hover:bg-amber-400 text-slate-950 p-2 rounded-xl font-bold shadow-md active:scale-95 transition-all"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
