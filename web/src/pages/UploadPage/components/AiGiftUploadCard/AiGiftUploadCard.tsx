import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { uploadPageOf } from '../../../../lib/analytics/uploadEntry';
import { useQueryClient } from '@tanstack/react-query';
import {
  keepAiGift,
  readAiGiftNow,
  useAiGift,
} from '../../../../lib/hooks/useAiGift';
import {
  giftAlreadyHad,
  giftOfferOf,
  type GiftOffer,
} from '../../../../lib/backend/aiGift';
import type { AiProvidersSession } from '../../../../lib/aiProvider/aiProviders';
import { track } from '../../../../lib/analytics/track';
import { useUploadZoneActivity } from '../../../../lib/upload/uploadZoneActivity';
import { giftHandoffState } from '../../../../lib/aiGift/giftHandoff';
import { getHeldGiftFileStore } from '../../../../lib/aiGift/heldGiftFile';
import type { HeldFileStore } from '../../../../lib/upload/heldFile';
import {
  acceptedByGift,
  readByClaudeCards,
} from '../../../../lib/aiGift/giftFileKinds';
import { recordAiChoice } from '../../../../lib/data_layer/aiChoice';
import { getStoredPassToken } from '../../../../lib/anonymousPass';
import { forgetGiftSignupOrigin } from '../../../../lib/aiGift/giftSignupOrigin';
import sharedStyles from '../../../../styles/shared.module.css';
import { HeldFileRows } from './HeldFileRows';
import { saveValueInLocalStorage } from '../../../../lib/data_layer/saveValueInLocalStorage';
import { UploadModeSwitch, type UploadMode } from './UploadModeSwitch';
import { AiNotesDropzone } from './AiNotesDropzone';
import { GiftConvertStep } from './GiftConvertStep';
import { GiftSignupStep } from './GiftSignupStep';
import { uploadInputFormat } from './uploadInputFormat';
import styles from './AiGiftUploadCard.module.css';

const AI_FLAG_KEY = 'claude-ai-flashcards';
const SURFACE = 'upload_card';

// Asked by the upload form once a chosen file passed its own checks: true
// when the card takes the file instead of the form sending it.
export type HoldChosenFiles = (files: File[]) => boolean;

interface Props {
  // undefined while the session is still loading: the offer waits for it.
  signedIn: boolean | undefined;
  children: (
    holdChosenFiles: HoldChosenFiles | undefined,
    formHidden: boolean
  ) => ReactNode;
  heldFiles?: HeldFileStore;
  // The page's own Claude choice for a signed-out visitor: the card follows
  // it, and keeps its switch and footnote for signed-in accounts only.
  aiChosen?: boolean;
  aiProviders?: AiProvidersSession | null;
  frame?: 'card' | 'host';
}

// claudeFirst: the file came in through the With Claude mode, so the switch
// may start on. A file chosen in the As written mode starts with it off.
interface Held {
  files: File[];
  kept: boolean | null;
  claudeFirst: boolean;
}

// The offer shows only where the server says so: to a signed-out visitor
// while the gift is open, and to a signed-in account that holds or can get
// gift credits. A signed-out pass holder pays through the pass, so it gets
// the upload form exactly as it is, like anyone else outside the offer.
function activeOffer(
  offer: GiftOffer | null,
  signedIn: boolean | undefined,
  passHolder: boolean
): GiftOffer | null {
  if (offer == null || signedIn == null || passHolder) return null;
  return signedIn === offer.hasCredits ? offer : null;
}

// A kept file that comes back to an account the gift cannot pay for waits
// for the person's own click, with the reason, before it converts.
function ReturnedFileStep({
  files,
  hadGift,
  onConvert,
  onRemove,
}: Readonly<{
  files: readonly File[];
  hadGift: boolean;
  onConvert: () => void;
  onRemove: () => void;
}>) {
  const { t } = useTranslation('aiGift');
  return (
    <div className={styles.step} data-testid="returned-file">
      <HeldFileRows files={files} onRemove={onRemove} />
      <p className={styles.signupLead}>
        {hadGift ? t('card.usedLine') : t('card.returnedLine')}
      </p>
      <button
        type="button"
        className={`${sharedStyles.btnPrimary} ${styles.chooseButton}`}
        onClick={onConvert}
      >
        {t('card.returnedConvert')}
      </button>
    </div>
  );
}

function modeOf(aiChosen: boolean): UploadMode {
  return aiChosen ? 'ai' : 'notion';
}

function SignedInFootnote({ offer }: Readonly<{ offer: GiftOffer }>) {
  const { t } = useTranslation('aiGift');
  if (offer.inUse && !offer.usableNow) return <>{t('inUseNow')}</>;
  return <>{t('card.footnoteSignedIn', { count: offer.credits })}</>;
}

export function AiGiftUploadCard({
  signedIn: session,
  children,
  heldFiles = getHeldGiftFileStore(),
  aiChosen,
  aiProviders,
  frame = 'card',
}: Readonly<Props>) {
  const signedIn = session === true;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const zone = useUploadZoneActivity();
  const status = useAiGift(signedIn);
  const passHolder = !signedIn && getStoredPassToken() != null;
  const offer = activeOffer(giftOfferOf(status), session, passHolder);
  const active = offer != null;
  const usable = offer?.usableNow === true;
  const inUse = offer?.inUse === true;
  const atCardLimit = zone === 'locked';
  const [switchMode, setMode] = useState<UploadMode>('notion');
  const mode = signedIn ? switchMode : modeOf(aiChosen === true);
  const [held, setHeld] = useState<Held | null>(null);
  const [returned, setReturned] = useState<File[] | null>(null);
  const [checking, setChecking] = useState<File[] | null>(null);
  const checkingRef = useRef<File[] | null>(null);
  const shownRef = useRef(false);
  const modeTrackedRef = useRef(false);

  const handOff = (files: File[], claude: boolean | null) => {
    setHeld(null);
    navigate('/upload/', {
      state: giftHandoffState({ files, claude, from: uploadPageOf(pathname) }),
    });
  };

  const keepForSignup = (files: File[]) => {
    setHeld({ files, kept: null, claudeFirst: true });
    void heldFiles.save(files).then((kept) => {
      setHeld((current) =>
        current?.files === files ? { ...current, kept } : current
      );
    });
  };

  const convertAsUsual = (files: File[]) => {
    if (atCardLimit) {
      setMode('notion');
    } else {
      handOff(files, null);
    }
  };

  const check = (files: File[] | null) => {
    checkingRef.current = files;
    setChecking(files);
  };

  const askAgain = async (files: File[], claudeFirst: boolean) => {
    setHeld(null);
    check(files);
    const fresh = await readAiGiftNow();
    if (checkingRef.current !== files) return;
    await keepAiGift(queryClient, fresh);
    if (checkingRef.current !== files) return;
    check(null);
    if (giftOfferOf(fresh)?.usableNow === true) {
      setHeld({ files, kept: true, claudeFirst });
    } else {
      convertAsUsual(files);
    }
  };

  useEffect(
    () => () => {
      checkingRef.current = null;
    },
    []
  );

  const take = (files: File[], via: 'card' | 'page') => {
    track('file_dropped', {
      surface: SURFACE,
      mode,
      via,
      signed_in: signedIn,
      format: uploadInputFormat(files),
    });
    if (!signedIn) {
      keepForSignup(files);
    } else if (usable && readByClaudeCards(files)) {
      setHeld({ files, kept: true, claudeFirst: mode === 'ai' });
    } else if (inUse && readByClaudeCards(files)) {
      void askAgain(files, mode === 'ai');
    } else {
      convertAsUsual(files);
    }
  };

  useEffect(() => {
    void heldFiles.sweep();
  }, [heldFiles]);

  const discardHeld = () => {
    setHeld(null);
    void heldFiles.discard();
    forgetGiftSignupOrigin();
  };

  useEffect(() => {
    if (!active || shownRef.current) return;
    shownRef.current = true;
    track('upload_card_viewed', { surface: SURFACE, signed_in: signedIn });
  }, [active, signedIn]);

  // The file kept through sign-up comes back whenever the person is signed
  // in, once the gift status is known: to the convert step while the gift can
  // pay for it, and otherwise as a row that converts the usual way only when
  // the person presses the button.
  const statusKnown = status != null;
  useEffect(() => {
    if (!signedIn || !statusKnown) return;
    let live = true;
    void heldFiles.take().then((files) => {
      if (!live || files == null) return;
      if (usable && readByClaudeCards(files)) {
        setMode('ai');
        setHeld({ files, kept: true, claudeFirst: true });
      } else {
        setReturned(files);
      }
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, statusKnown, heldFiles]);

  const holdChosenFiles: HoldChosenFiles = (files) => {
    if (signedIn) {
      if (!(usable || inUse) || !readByClaudeCards(files)) return false;
    } else if (mode !== 'ai' || !acceptedByGift(files)) {
      return false;
    }
    take(files, 'page');
    return true;
  };

  const chooseMode = (next: UploadMode) => {
    if (next === mode) return;
    setMode(next);
    if (next === 'ai' && !modeTrackedRef.current) {
      modeTrackedRef.current = true;
      track('ai_mode_selected', { surface: SURFACE, signed_in: signedIn });
    }
  };

  const convert = (claude: boolean, changed: boolean) => {
    if (held == null) return;
    if (changed) {
      saveValueInLocalStorage(AI_FLAG_KEY, String(claude), null);
      recordAiChoice();
      track(claude ? 'upload_ai_turned_on' : 'upload_ai_turned_off', {
        surface: 'convert_step',
      });
    }
    if (!claude && atCardLimit) {
      setHeld(null);
      setMode('notion');
      return;
    }
    handOff(held.files, claude);
  };

  const keptPastChoice = !signedIn && mode !== 'ai' && held != null;
  useEffect(() => {
    if (!keptPastChoice) return;
    setHeld(null);
    void heldFiles.discard();
    forgetGiftSignupOrigin();
  }, [keptPastChoice, heldFiles]);
  const shownHeld = keptPastChoice ? null : held;

  const holding = active && (shownHeld != null || checking != null);
  // At the monthly limit only the AI mode, while the gift can pay, steps past
  // the form's limit wall; Notion export mode shows the wall as before.
  const pastWall = !atCardLimit || usable;
  const formShown =
    !holding && (mode === 'notion' || zone === 'busy' || !pastWall);
  const formHidden = active && !formShown;
  const dropzoneShown =
    active && !holding && mode === 'ai' && zone !== 'busy' && pastWall;

  // The form keeps one place in the tree whether or not the offer shows, so
  // the offer arriving after the gift status loads never remounts it.
  const activeClass = frame === 'host' ? styles.inPanel : styles.card;

  return (
    <>
      <div
        className={active ? activeClass : styles.passThrough}
        data-testid="upload-card"
      >
        {active && signedIn && (
          <UploadModeSwitch mode={mode} onChange={chooseMode} />
        )}
        {active && checking != null && (
          <div className={styles.step} aria-busy="true">
            <HeldFileRows files={checking} onRemove={() => check(null)} />
          </div>
        )}
        {offer != null && held != null && signedIn && (
          <GiftConvertStep
            files={held.files}
            creditsLeft={offer.credits}
            aiProviders={aiProviders}
            switchOnByDefault={offer.switchOnByDefault && held.claudeFirst}
            onConvert={convert}
            onRemove={() => setHeld(null)}
          />
        )}
        {offer != null && shownHeld != null && !signedIn && (
          <GiftSignupStep
            files={shownHeld.files}
            kept={shownHeld.kept}
            onRemove={discardHeld}
          />
        )}
        {dropzoneShown && (
          <AiNotesDropzone onFiles={(files) => take(files, 'card')} />
        )}
        {returned != null && (
          <ReturnedFileStep
            files={returned}
            hadGift={giftAlreadyHad(status)}
            onConvert={() => {
              setReturned(null);
              handOff(returned, null);
            }}
            onRemove={() => setReturned(null)}
          />
        )}
        <div
          className={active ? undefined : styles.passThrough}
          hidden={formHidden}
        >
          {children(active ? holdChosenFiles : undefined, formHidden)}
        </div>
      </div>
      {offer != null && signedIn && (
        <p className={styles.footnote}>
          <SignedInFootnote offer={offer} />
        </p>
      )}
    </>
  );
}
