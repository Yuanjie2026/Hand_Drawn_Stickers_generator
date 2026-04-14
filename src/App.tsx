import React, { useState, useEffect, useRef } from 'react';
import { GoogleGenAI } from '@google/genai';
import { Copy, Download, Loader2, Sparkles, Star, Upload, Check, History, LogIn, LogOut, User as UserIcon, X, Trash2 } from 'lucide-react';
import { 
  auth, 
  db, 
  googleProvider, 
  signInWithPopup, 
  signOut, 
  onAuthStateChanged, 
  collection, 
  addDoc, 
  query, 
  where, 
  orderBy, 
  onSnapshot, 
  serverTimestamp,
  handleFirestoreError,
  OperationType,
  User,
  doc,
  updateDoc
} from './firebase';
import { deleteDoc } from 'firebase/firestore';


interface StickerRecord {
  id: string;
  subject: string;
  imageUrl: string;
  createdAt: any;
}

export default function App() {
  const ai = useRef(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' })).current;
  const [user, setUser] = useState<User | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [history, setHistory] = useState<StickerRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [originalGeneratedImage, setOriginalGeneratedImage] = useState<string | null>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [customBgColor, setCustomBgColor] = useState('#ffffff');
  const [currentStickerId, setCurrentStickerId] = useState<string | null>(null);
  const [isSavingColor, setIsSavingColor] = useState(false);

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const blob = items[i].getAsFile();
          if (blob) {
            setFile(blob);
            setPreviewUrl(URL.createObjectURL(blob));
            setGeneratedImage(null);
            setError(null);
            break;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!isAuthReady || !user) {
      setHistory([]);
      return;
    }

    const q = query(
      collection(db, 'stickers'),
      where('userId', '==', user.uid),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const records: StickerRecord[] = [];
      snapshot.forEach((doc) => {
        records.push({ id: doc.id, ...doc.data() } as StickerRecord);
      });
      
      // Sort in memory to handle pending writes (where createdAt is null)
      // Pending writes should appear at the top (newest)
      records.sort((a, b) => {
        const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : Date.now();
        const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : Date.now();
        return timeB - timeA;
      });
      
      setHistory(records);
    }, (err) => {
      handleFirestoreError(err, OperationType.LIST, 'stickers');
    });

    return () => unsubscribe();
  }, [user, isAuthReady]);

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      console.error("Login failed:", err);
      const firebaseError = err as { code?: string; message?: string };
      if (firebaseError.code === 'auth/unauthorized-domain') {
        setError("Login failed: this domain is not authorized in Firebase Auth. Add localhost to Authorized domains.");
      } else if (firebaseError.code === 'auth/popup-blocked') {
        setError("Login failed: popup was blocked by the browser. Allow popups and try again.");
      } else if (firebaseError.code === 'auth/popup-closed-by-user') {
        setError("Login cancelled before completion.");
      } else {
        setError(`Login failed. ${firebaseError.message || 'Please try again.'}`);
      }
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const selectedFile = e.target.files[0];
      setFile(selectedFile);
      setPreviewUrl(URL.createObjectURL(selectedFile));
      setGeneratedImage(null);
      setError(null);
    }
  };

  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = error => reject(error);
    });
  };

  const compressForFirestore = (dataUrl: string): Promise<string> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
        }
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = reject;
      img.src = dataUrl;
    });
  };

  const replaceColor = (dataUrl: string, newColorHex: string): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(dataUrl);
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;

        const bgR = data[0];
        const bgG = data[1];
        const bgB = data[2];

        const hex = newColorHex.replace('#', '');
        const newR = parseInt(hex.substring(0, 2), 16);
        const newG = parseInt(hex.substring(2, 4), 16);
        const newB = parseInt(hex.substring(4, 6), 16);

        const tolerance = 40;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];

          if (Math.abs(r - bgR) < tolerance &&
              Math.abs(g - bgG) < tolerance &&
              Math.abs(b - bgB) < tolerance) {
            data[i] = newR;
            data[i + 1] = newG;
            data[i + 2] = newB;
          }
        }

        ctx.putImageData(imageData, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
      };
      img.src = dataUrl;
    });
  };

  const handleColorChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const newColor = e.target.value;
    setCustomBgColor(newColor);
    if (originalGeneratedImage) {
      const newImage = await replaceColor(originalGeneratedImage, newColor);
      setGeneratedImage(newImage);
    }
  };

  const handleSaveColor = async () => {
    if (!generatedImage || !currentStickerId) return;
    setIsSavingColor(true);
    try {
      if (user && !currentStickerId.startsWith('local-')) {
        const compressedImgData = await compressForFirestore(generatedImage);
        await updateDoc(doc(db, 'stickers', currentStickerId), {
          imageUrl: compressedImgData
        });
      } else {
        setHistory(prev => prev.map(item => 
          item.id === currentStickerId ? { ...item, imageUrl: generatedImage } : item
        ));
      }
      setShowColorPicker(false);
    } catch (err) {
      console.error("Failed to save new color:", err);
      setError("Failed to save color change.");
    } finally {
      setIsSavingColor(false);
    }
  };

  const saveStickerToFirestore = async (imageUrl: string, stickerSubject: string): Promise<string | null> => {
    if (!user) return null;
    try {
      const docRef = await addDoc(collection(db, 'stickers'), {
        userId: user.uid,
        subject: stickerSubject,
        imageUrl: imageUrl,
        createdAt: serverTimestamp()
      });
      return docRef.id;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'stickers');
      throw err; // Re-throw to be caught by handleGenerate
    }
  };

  const deleteSticker = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      if (id.startsWith('local-')) {
        setHistory(prev => prev.filter(item => item.id !== id));
      } else {
        await deleteDoc(doc(db, 'stickers', id));
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `stickers/${id}`);
    }
  };

  const resizeImage = (file: File, maxWidth: number, maxHeight: number): Promise<string> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.src = URL.createObjectURL(file);
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxWidth) {
            height *= maxWidth / width;
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width *= maxHeight / height;
            height = maxHeight;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        resolve(dataUrl.split(',')[1]);
      };
      img.onerror = reject;
    });
  };

  const handleGenerate = async () => {
    if (!file || !subject) {
      setError("Please upload a photo and enter a subject first.");
      return;
    }
    
    setLoading(true);
    setError(null);
    setGeneratedImage(null);
    setOriginalGeneratedImage(null);
    setShowColorPicker(false);
    setCurrentStickerId(null);
    setStatus("Initializing...");
    
    console.log("--- Starting Generation ---");
    
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error("GEMINI_API_KEY is missing. Please check your environment variables.");
      }

      setStatus("Processing photo...");
      console.log("Resizing image...");
      // Resize to a slightly smaller size to be safer
      const base64String = await resizeImage(file, 800, 800);
      const mimeType = "image/jpeg";
      console.log("Resized image data length:", base64String.length);

      setStatus("Preparing prompt...");
      const prompt = `【Positive Prompt】A high-resolution image of a single, standalone die-cut sticker, perfectly isolated on a pure solid background that matches the dominant background color of the provided photo. The sticker features a primitive, highly simplified hand-drawn illustration of ${subject}. The design is naive, raw art aesthetic, heavily resembling a rough wood block print or a clunky, thick permanent marker sketch. It features extremely thick, high contrast black ink strokes. Crucially, retain the natural, inherent colors of the subject from the photo, but render them exclusively as completely opaque, flat, solid color blocks. The subject must be fully filled with solid colors, with absolutely no transparency, no unpainted gaps, and no see-through areas inside the subject. Absolutely no shading, blending, or gradients. The entire design is enclosed within a prominent, thick, highly irregular, pure white die-cut paper border, making it appear as a physical, ready-to-peel sticker.

【Negative Prompt】transparent subject, semi-transparent, opacity, unpainted gaps inside subject, see-through, context, scenery, complex background, text, fine details, delicate lines, thin outlines, ballpoint pen, realistic proportions, smooth vector edges, clean digital art, 3D, photorealistic, gradient, shading, drop shadow, soft blending, watercolor, soft pastels.`;

      setStatus("Generating sticker (this may take a moment)...");
      console.log("Calling Gemini API with model: gemini-2.5-flash-image");
      
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: {
          parts: [
            {
              inlineData: {
                data: base64String,
                mimeType: mimeType,
              },
            },
            {
              text: prompt,
            },
          ],
        },
        config: {
          imageConfig: {
            aspectRatio: "1:1"
          }
        }
      });

      console.log("Gemini API Full Response:", JSON.stringify(response, null, 2));

      setStatus("Processing response...");
      let foundImage = false;
      let textResponse = "";

      if (response.candidates && response.candidates[0]) {
        const candidate = response.candidates[0];
        console.log("Candidate finish reason:", candidate.finishReason);
        
        if (candidate.finishReason && candidate.finishReason !== 'STOP') {
          throw new Error(`Generation stopped early. Reason: ${candidate.finishReason}. This often happens due to safety filters.`);
        }

        if (candidate.content && candidate.content.parts) {
          for (const part of candidate.content.parts) {
            if (part.inlineData) {
              console.log("Image part found!");
              const mime = part.inlineData.mimeType || 'image/png';
              const imgData = `data:${mime};base64,${part.inlineData.data}`;
              setGeneratedImage(imgData);
              foundImage = true;
              
              if (user) {
                console.log("Compressing image for Firestore...");
                const compressedImgData = await compressForFirestore(imgData);
                console.log("Saving to Firestore...");
                const newId = await saveStickerToFirestore(compressedImgData, subject);
                setCurrentStickerId(newId);
              } else {
                console.log("User not logged in, saving to local session history...");
                const newId = `local-${Date.now()}`;
                setCurrentStickerId(newId);
                setHistory(prev => [{
                  id: newId,
                  subject: subject,
                  imageUrl: imgData,
                  createdAt: { toMillis: () => Date.now() }
                }, ...prev]);
              }
              setOriginalGeneratedImage(imgData);
              break;
            } else if (part.text) {
              textResponse += part.text;
            }
          }
        }
      }

      if (!foundImage) {
        if (textResponse) {
          throw new Error(`Model returned text instead of an image: ${textResponse}`);
        } else {
          throw new Error("No image was returned. The AI might have filtered the content or encountered a temporary issue.");
        }
      }

      setStatus(null);
      console.log("--- Generation Complete ---");
    } catch (err: any) {
      console.error("Generation Error Details:", err);
      let errorMessage = "An unexpected error occurred.";
      
      if (err.message) {
        if (err.message.includes("500") || err.message.includes("Internal error")) {
          errorMessage = "The AI service encountered a temporary internal error. This usually resolves itself in a few minutes. Please try again shortly.";
        } else {
          errorMessage = err.message;
        }
      } else if (typeof err === 'object') {
        errorMessage = JSON.stringify(err);
      }
      
      setError(errorMessage);
      setStatus(null);
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = async (imgUrl: string) => {
    try {
      const img = new Image();
      img.src = imgUrl;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
      });

      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0);

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, 'image/png');
      });

      if (!blob) throw new Error("Failed to create PNG blob");

      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': blob
        })
      ]);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
      setError("Failed to copy image. Your browser might not support this feature.");
    }
  };

  const downloadImage = (imgUrl: string, stickerSubject: string) => {
    const link = document.createElement('a');
    link.href = imgUrl;
    link.download = `sticker-${stickerSubject.replace(/\s+/g, '-').toLowerCase() || 'result'}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-screen bg-[#f4f0e6] text-[#1a1a1a] font-sans flex flex-col p-4 md:p-8 overflow-x-hidden">
      {/* Header / Auth */}
      <div className="max-w-6xl w-full mx-auto flex justify-end items-center mb-4">
        <div className="flex items-center gap-4">
          {user ? (
            <div className="flex items-center gap-4">
              <button 
                onClick={() => setShowHistory(true)}
                className="flex items-center gap-2 font-mono text-sm hover:underline"
              >
                <History className="w-4 h-4" /> History ({history.length})
              </button>
              <div className="flex items-center gap-2 bg-white/50 px-3 py-1.5 rounded-full border border-[#d1ccc0]">
                {user.photoURL ? (
                  <img src={user.photoURL} alt={user.displayName || ''} className="w-6 h-6 rounded-full" />
                ) : (
                  <UserIcon className="w-4 h-4" />
                )}
                <span className="text-xs font-mono hidden sm:inline">{user.displayName || user.email}</span>
                <button onClick={handleLogout} className="text-xs font-mono text-red-600 hover:underline ml-2">Logout</button>
              </div>
            </div>
          ) : (
            <button 
              onClick={handleLogin}
              className="flex items-center gap-2 bg-[#1a1a1a] text-white px-4 py-2 font-mono text-sm hover:bg-black transition-colors rounded shadow-md"
            >
              <LogIn className="w-4 h-4" /> Login with Google
            </button>
          )}
        </div>
      </div>

      <div className="max-w-6xl w-full mx-auto grid grid-cols-1 lg:grid-cols-2 gap-16 lg:gap-24 items-center flex-grow">
        {/* Left Column */}
        <div className="space-y-10 z-10">
          <div className="space-y-4">
            <h1 className="text-5xl md:text-6xl lg:text-7xl font-serif leading-tight tracking-tight">
              Hand-Drawn<br/>
              <span className="italic">Stickers.</span>
            </h1>
            <p className="text-lg text-gray-700 max-w-md leading-relaxed">
              Not a figment of your imagination. Turn any photo into a sticker-like, hand-drawn image. {user ? "Your creations are saved to your history." : "Login to save your sticker history."}
            </p>
          </div>
          
          <div className="space-y-8 bg-white/50 p-6 rounded-xl border border-[#d1ccc0] shadow-sm backdrop-blur-sm">
            <div>
              <label className="block text-xs font-mono font-bold mb-3 uppercase tracking-widest text-gray-500">1. Upload Photo</label>
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-4">
                  <label className="cursor-pointer bg-[#1a1a1a] text-white px-5 py-2.5 font-mono text-sm hover:bg-black transition-colors flex items-center gap-2 shadow-md">
                    <Upload className="w-4 h-4" />
                    Choose File
                    <input type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
                  </label>
                  <span className="font-mono text-xs text-gray-600 truncate max-w-[200px]">
                    {file ? file.name : "No file chosen"}
                  </span>
                  {file && (
                    <button 
                      onClick={() => { setFile(null); setPreviewUrl(null); setGeneratedImage(null); }}
                      className="text-xs font-mono text-red-500 hover:text-red-700 underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <p className="text-[10px] font-mono text-gray-500 italic">
                  * You can also paste an image directly from your clipboard (Ctrl+V / Cmd+V)
                </p>
              </div>
              {previewUrl && (
                <div className="mt-4 w-24 h-24 border-2 border-[#1a1a1a] p-1 bg-white shadow-sm transform -rotate-2">
                  <img src={previewUrl} alt="Preview" className="w-full h-full object-cover" />
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-mono font-bold mb-3 uppercase tracking-widest text-gray-500">2. Define Subject</label>
              <input 
                type="text" 
                value={subject}
                onChange={e => setSubject(e.target.value)}
                placeholder=""
                className="w-full bg-transparent border-b-2 border-[#1a1a1a] py-2 font-mono text-lg focus:outline-none focus:border-blue-600 transition-colors placeholder:text-gray-400"
              />
            </div>

            <div className="flex gap-2">
              <button 
                onClick={handleGenerate}
                disabled={!file || !subject || loading}
                className="bg-[#1a1a1a] text-white px-8 py-4 font-mono font-bold uppercase tracking-widest hover:bg-black disabled:opacity-50 disabled:cursor-not-allowed transition-all flex-grow flex justify-center items-center gap-2 shadow-lg"
              >
                {loading ? <Loader2 className="animate-spin w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
                {loading ? "Generating..." : "Generate Sticker"}
              </button>
            </div>
            
            {!user && (
              <p className="text-[10px] font-mono text-center text-gray-500 italic">
                * Create an account to save your generated stickers to history.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 pt-6 border-t border-gray-300/50">
            <div>
              <h3 className="text-[10px] font-bold tracking-widest uppercase mb-1 text-gray-500">Style</h3>
              <p className="font-mono text-sm">Raw Art</p>
            </div>
            <div>
              <h3 className="text-[10px] font-bold tracking-widest uppercase mb-1 text-gray-500">Border</h3>
              <p className="font-mono text-sm">Die-cut</p>
            </div>
            <div>
              <h3 className="text-[10px] font-bold tracking-widest uppercase mb-1 text-gray-500">Colors</h3>
              <p className="font-mono text-sm">Solid Block</p>
            </div>
            <div>
              <h3 className="text-[10px] font-bold tracking-widest uppercase mb-1 text-gray-500">Output</h3>
              <p className="font-mono text-sm">1:1 PNG</p>
            </div>
          </div>
        </div>

        {/* Right Column - The Computer */}
        <div className="relative flex justify-center mt-12 lg:mt-0 lg:-translate-y-16">
          {/* Computer CSS Art */}
          <div className="relative w-[320px] md:w-[380px] h-[400px] md:h-[460px] bg-[#e8e4d9] rounded-t-2xl rounded-b-md shadow-2xl border-b-[12px] border-r-[12px] border-[#d1ccc0] flex flex-col items-center p-5 md:p-6 pb-12 z-10">
            {/* Screen Bezel */}
            <div className="w-full h-[240px] md:h-[280px] bg-[#d1ccc0] rounded-2xl p-3 md:p-4 shadow-inner border-t-4 border-l-4 border-[#f5f2eb]">
              {/* CRT Screen */}
              <div className="w-full h-full bg-[#1e1e1e] rounded-xl overflow-hidden relative shadow-[inset_0_0_20px_rgba(0,0,0,0.8)] flex items-center justify-center group">
                {/* Screen Content */}
                {generatedImage ? (
                  <>
                    <img src={generatedImage} alt="Generated Sticker" className="w-full h-full object-contain p-2" />
                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-3 backdrop-blur-sm">
                      <button 
                        onClick={() => copyToClipboard(generatedImage)}
                        className="bg-white text-black px-4 py-2 font-mono text-sm font-bold flex items-center gap-2 hover:bg-gray-200 rounded shadow-lg transform hover:scale-105 transition-all w-40 justify-center"
                      >
                        {copied ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                        {copied ? "Copied!" : "Copy PNG"}
                      </button>
                      <button 
                        onClick={() => downloadImage(generatedImage, subject)}
                        className="bg-white text-black px-4 py-2 font-mono text-sm font-bold flex items-center gap-2 hover:bg-gray-200 rounded shadow-lg transform hover:scale-105 transition-all w-40 justify-center"
                      >
                        <Download className="w-4 h-4" /> Download
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="text-[#4af626] font-mono text-[10px] md:text-xs p-4 w-full h-full flex flex-col">
                    <div className="flex justify-between border-b border-[#4af626]/30 pb-2 mb-2">
                      <span>StickerOS 1.0</span>
                      <span>MEM: 640K</span>
                    </div>
                    <p className="mt-2">{'>'} System ready.</p>
                    <p>{'>'} Waiting for image input...</p>
                    {status && (
                      <p className="mt-2 text-yellow-400">{'>'} Status: {status}</p>
                    )}
                    {loading && (
                      <p className="animate-pulse text-yellow-400">{'>'} Generating sticker...</p>
                    )}
                    {error && (
                      <div className="mt-2 text-red-500 overflow-y-auto max-h-[120px] scrollbar-hide">
                        <p>{'>'} Error: {error}</p>
                      </div>
                    )}
                  </div>
                )}
                {/* Scanlines */}
                <div className="absolute inset-0 pointer-events-none bg-[linear-gradient(transparent_50%,rgba(0,0,0,0.1)_50%)] bg-[length:100%_4px]"></div>
                {/* Screen Glare */}
                <div className="absolute top-0 left-0 w-full h-1/2 bg-gradient-to-b from-white/5 to-transparent pointer-events-none transform -skew-y-6"></div>
              </div>
            </div>
            
            {/* Floppy Drive */}
            <div className="w-20 md:w-24 h-3 bg-[#2a2a2a] rounded-sm mt-6 md:mt-8 relative self-end mr-2 md:mr-4 shadow-inner border-b border-gray-600">
              <div className="absolute right-2 top-[2px] w-1.5 h-1.5 bg-red-500 rounded-full shadow-[0_0_4px_rgba(239,68,68,0.8)]"></div>
            </div>

            {/* Vents */}
            <div className="absolute bottom-6 right-6 flex gap-1.5">
              <div className="w-1.5 h-6 md:h-8 bg-[#c0bba9] rounded-full shadow-inner"></div>
              <div className="w-1.5 h-6 md:h-8 bg-[#c0bba9] rounded-full shadow-inner"></div>
              <div className="w-1.5 h-6 md:h-8 bg-[#c0bba9] rounded-full shadow-inner"></div>
              <div className="w-1.5 h-6 md:h-8 bg-[#c0bba9] rounded-full shadow-inner"></div>
            </div>

            {/* Stickers on the computer */}
            <div className="absolute bottom-16 left-6 md:left-8 w-8 h-8 md:w-10 md:h-10 bg-orange-600 rounded-full shadow-md transform -rotate-12 border-2 border-white/20"></div>
            <div className="absolute bottom-10 left-10 md:left-12 w-12 h-12 md:w-14 md:h-14 bg-white rounded-lg shadow-md transform rotate-6 flex items-center justify-center border border-gray-200">
              <Star className="text-blue-600 w-6 h-6 md:w-8 md:h-8 fill-blue-600" />
            </div>
            <div className="absolute bottom-6 left-20 md:left-24 bg-red-700 text-white text-[6px] md:text-[7px] font-bold px-2 py-1 transform -rotate-3 border-2 border-white shadow-sm tracking-wider">
              MACHINE<br/>INTELLIGENCE
            </div>
            <div className="absolute top-1/2 -left-3 md:-left-4 w-6 h-10 md:w-8 md:h-12 bg-yellow-400 rounded shadow-md transform -rotate-12 border border-yellow-500 flex items-center justify-center">
              <div className="w-3 h-3 md:w-4 md:h-4 bg-white rounded-full opacity-50"></div>
            </div>
          </div>

          {/* Keyboard Hint */}
          {generatedImage && !showColorPicker && (
            <div className="absolute -bottom-24 md:-bottom-28 w-full text-center z-10 animate-in fade-in duration-1000">
              <p className="font-mono text-[10px] md:text-xs uppercase tracking-widest text-gray-500">
                * Click keyboard to change background color
              </p>
            </div>
          )}

          {/* Keyboard */}
          <div 
            className={`absolute -bottom-12 md:-bottom-14 w-[380px] md:w-[460px] h-28 md:h-32 bg-[#e8e4d9] rounded-t-xl rounded-b-md border-b-[8px] md:border-b-[10px] border-r-[4px] md:border-r-[6px] border-[#d1ccc0] transform perspective-[800px] rotateX-[30deg] flex flex-col justify-center px-6 md:px-8 gap-1 md:gap-1.5 z-20 transition-all duration-500 ${generatedImage ? 'cursor-pointer hover:bg-[#e0dcd0]' : ''} ${generatedImage && !showColorPicker ? 'shadow-[0_0_20px_rgba(0,0,0,0.15)] ring-2 ring-white/50 brightness-105' : 'shadow-2xl'}`}
            onClick={() => generatedImage && setShowColorPicker(!showColorPicker)}
            title={generatedImage ? "Click to change background color" : ""}
          >
            {/* Keys */}
            <div className="flex justify-center gap-1 md:gap-1.5">
              {Array.from({length: 14}).map((_, i) => <div key={i} className="w-4 h-4 md:w-5 md:h-5 bg-[#f5f2eb] rounded shadow-sm border-b-2 border-[#d1ccc0]"></div>)}
            </div>
            <div className="flex justify-center gap-1 md:gap-1.5">
              {Array.from({length: 13}).map((_, i) => <div key={i} className="w-5 h-4 md:w-6 md:h-5 bg-[#f5f2eb] rounded shadow-sm border-b-2 border-[#d1ccc0]"></div>)}
            </div>
            <div className="flex justify-center gap-1 md:gap-1.5">
              {Array.from({length: 12}).map((_, i) => <div key={i} className="w-6 h-4 md:w-7 md:h-5 bg-[#f5f2eb] rounded shadow-sm border-b-2 border-[#d1ccc0]"></div>)}
            </div>
            <div className="flex justify-center gap-1 md:gap-1.5">
              <div className="w-40 md:w-48 h-4 md:h-5 bg-[#f5f2eb] rounded shadow-sm border-b-2 border-[#d1ccc0]"></div>
            </div>
          </div>

          {/* Color Picker Popover */}
          {showColorPicker && (
            <div className="absolute -bottom-40 md:-bottom-44 bg-white p-4 rounded-lg shadow-2xl border-2 border-[#1a1a1a] z-50 flex flex-col gap-3 animate-in fade-in slide-in-from-bottom-4">
              <label className="text-xs font-mono font-bold uppercase tracking-widest text-gray-500">Background Color</label>
              <div className="flex items-center gap-3">
                <input 
                  type="color" 
                  value={customBgColor}
                  onChange={handleColorChange}
                  className="w-10 h-10 cursor-pointer rounded border border-gray-300"
                />
                <button 
                  onClick={handleSaveColor}
                  disabled={isSavingColor}
                  className="bg-[#1a1a1a] text-white px-4 py-2 font-mono text-sm hover:bg-black disabled:opacity-50 transition-colors"
                >
                  {isSavingColor ? "Saving..." : "Save"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* History Modal */}
      {showHistory && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#f4f0e6] w-full max-w-4xl h-[80vh] rounded-2xl shadow-2xl border border-[#d1ccc0] flex flex-col overflow-hidden">
            <div className="p-6 border-b border-[#d1ccc0] flex justify-between items-center bg-white/50">
              <div className="flex items-center gap-3">
                <History className="w-6 h-6" />
                <h2 className="text-2xl font-serif">Sticker History</h2>
              </div>
              <button onClick={() => setShowHistory(false)} className="p-2 hover:bg-gray-200 rounded-full transition-colors">
                <X className="w-6 h-6" />
              </button>
            </div>
            
            <div className="flex-grow overflow-y-auto p-6">
              {history.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-gray-400 space-y-4">
                  <Sparkles className="w-12 h-12 opacity-20" />
                  <p className="font-mono">No stickers generated yet.</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-6">
                  {history.map((sticker) => (
                    <div key={sticker.id} className="group relative bg-white p-3 rounded-lg border border-[#d1ccc0] shadow-sm hover:shadow-md transition-all">
                      <div className="aspect-square bg-[#1e1e1e] rounded overflow-hidden mb-3">
                        <img src={sticker.imageUrl} alt={sticker.subject} className="w-full h-full object-contain" />
                      </div>
                      <p className="font-mono text-[10px] text-gray-500 uppercase tracking-wider mb-1 truncate">
                        {sticker.subject}
                      </p>
                      <div className="flex justify-between items-center">
                        <div className="flex gap-2">
                          <button 
                            onClick={() => copyToClipboard(sticker.imageUrl)}
                            className="p-1.5 hover:bg-gray-100 rounded transition-colors"
                            title="Copy"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button 
                            onClick={() => downloadImage(sticker.imageUrl, sticker.subject)}
                            className="p-1.5 hover:bg-gray-100 rounded transition-colors"
                            title="Download"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <button 
                          onClick={(e) => deleteSticker(e, sticker.id)}
                          className="p-1.5 hover:bg-red-50 text-red-400 hover:text-red-600 rounded transition-colors"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
