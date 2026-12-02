import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {createPhone, type PhoneStyle} from './phone';

// ---------- DOM ----------
const container = document.getElementById('scene')!;
const app = document.getElementById('app')!;
const statusEl = document.getElementById('status')!;
const videoInput = document.getElementById('video-input') as HTMLInputElement;
const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
const soundBtn = document.getElementById('sound-btn') as HTMLButtonElement;
const portraitBtn = document.getElementById('portrait-btn') as HTMLButtonElement;
const landscapeBtn = document.getElementById('landscape-btn') as HTMLButtonElement;
const rotateBtn = document.getElementById('rotate-btn') as HTMLButtonElement;
const resetBtn = document.getElementById('reset-btn') as HTMLButtonElement;
const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const exportVideoBtn = document.getElementById('export-video-btn') as HTMLButtonElement;
const galaxyBtn = document.getElementById('galaxy-btn') as HTMLButtonElement;
const iphoneBtn = document.getElementById('iphone-btn') as HTMLButtonElement;
const backgroundBlackBtn = document.getElementById('background-black-btn') as HTMLButtonElement;
const backgroundWhiteBtn = document.getElementById('background-white-btn') as HTMLButtonElement;
const backgroundImageBtn = document.getElementById('background-image-btn') as HTMLLabelElement;
const backgroundInput = document.getElementById('background-input') as HTMLInputElement;

// ---------- 渲染器 ----------
const renderer = new THREE.WebGLRenderer({
    antialias: true,
    preserveDrawingBuffer: true, // 导出 PNG / 视频需要
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000); // 默认纯黑背景，导出与预览一致

type BackgroundMode = 'black' | 'white' | 'image';
let backgroundMode: BackgroundMode = 'black';
let backgroundTexture: THREE.Texture | null = null;
let backgroundImageAspect = 1;
let backgroundIsLight = false;
let backgroundLoadId = 0;

const camera = new THREE.PerspectiveCamera(35, 9 / 16, 0.1, 100);
const CAMERA_HOME = new THREE.Vector3(0, 0, 13); // 正对手机，居中
camera.position.copy(CAMERA_HOME);

// 环境反射：金属边框和玻璃质感的关键（内置灯光房间，无需联网下载 HDR）
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
pmrem.dispose();

// ---------- 灯光 ----------
const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
keyLight.position.set(5, 8, 6);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x8fb0ff, 0.6);
fillLight.position.set(-6, 2, -4);
scene.add(fillLight);

// ---------- 手机（静止居中，方便看清屏幕操作） ----------
let phoneStyle: PhoneStyle = 'galaxy'; // 默认三星：居中小打孔，顶部干净不遮内容
let currentVideoAspect: number | undefined;
let phone = createPhone({style: phoneStyle});
scene.add(phone.group);

const INITIAL_ROTATION_Y = 0; // 初始正对屏幕
phone.group.rotation.set(0, INITIAL_ROTATION_Y, 0);

/** 释放旧手机的 GPU 资源 */
function disposeGroup(root: THREE.Object3D): void {
    root.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
            obj.geometry.dispose();
            const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of materials) {
                if ('map' in m && m.map instanceof THREE.Texture) m.map.dispose();
                m.dispose();
            }
        }
    });
}

/**
 * 按当前视频宽高比与机型重建手机：机身高度不变、宽度自适应，
 * 使屏幕比例与视频完全一致——视频恰好铺满屏幕，两侧无黑边、不裁切。
 */
function rebuildPhone(): void {
    const rotationY = phone.group.rotation.y;
    scene.remove(phone.group);
    disposeGroup(phone.group);
    phone = createPhone({videoAspect: currentVideoAspect, style: phoneStyle});
    phone.group.rotation.set(0, rotationY, 0);
    phone.setShadowTone(backgroundIsLight);
    scene.add(phone.group);
}

/** 把当前视频贴到手机屏幕（上传视频、切换机型后都需要重新贴） */
function applyVideoTexture(): void {
    if (!currentVideo || !currentVideoAspect) return;
    const texture = new THREE.VideoTexture(currentVideo);
    phone.setScreenTexture(texture, currentVideoAspect);
}

// ---------- 背景（黑色 / 白色 / 自定义图片） ----------
function updateBackgroundButtons(): void {
    backgroundBlackBtn.classList.toggle('active', backgroundMode === 'black');
    backgroundWhiteBtn.classList.toggle('active', backgroundMode === 'white');
    backgroundImageBtn.classList.toggle('active', backgroundMode === 'image');
    app.classList.toggle('light-background', backgroundIsLight);
}

/** 图片按 cover 铺满输出画面，居中裁切多余部分，不拉伸变形 */
function updateBackgroundTexture(): void {
    if (!backgroundTexture || backgroundMode !== 'image') return;
    const outputAspect = camera.aspect;
    if (backgroundImageAspect > outputAspect) {
        backgroundTexture.repeat.set(outputAspect / backgroundImageAspect, 1);
        backgroundTexture.offset.set((1 - backgroundTexture.repeat.x) / 2, 0);
    } else {
        backgroundTexture.repeat.set(1, backgroundImageAspect / outputAspect);
        backgroundTexture.offset.set(0, (1 - backgroundTexture.repeat.y) / 2);
    }
    backgroundTexture.updateMatrix();
}

function setSolidBackground(mode: 'black' | 'white'): void {
    if (isExporting) return;
    backgroundLoadId++; // 让尚未完成的图片加载失效
    backgroundMode = mode;
    backgroundIsLight = mode === 'white';
    scene.background = new THREE.Color(mode === 'white' ? 0xffffff : 0x000000);
    phone.setShadowTone(backgroundIsLight);
    updateBackgroundButtons();
}

/** 采样图片平均亮度，让投影在浅色图片上使用深色、深色图片上使用浅灰色 */
function imageAppearsLight(image: HTMLImageElement): boolean {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return false;
    ctx.drawImage(image, 0, 0, 32, 32);
    const pixels = ctx.getImageData(0, 0, 32, 32).data;
    let luminance = 0;
    let weight = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3] / 255;
        if (alpha === 0) continue;
        luminance += (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255 * alpha;
        weight += alpha;
    }
    return weight > 0 && luminance / weight > 0.55;
}

function loadBackground(file: File): void {
    if (isExporting) return;
    if (!file.type.startsWith('image/')) {
        alert('请选择 JPG、PNG、WebP 等图片文件');
        return;
    }

    const loadId = ++backgroundLoadId;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
        URL.revokeObjectURL(url);
        if (loadId !== backgroundLoadId) return;

        const texture = new THREE.Texture(image);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        backgroundTexture?.dispose();
        backgroundTexture = texture;
        backgroundImageAspect = image.naturalWidth / image.naturalHeight;
        backgroundMode = 'image';
        backgroundIsLight = imageAppearsLight(image);
        scene.background = texture;
        phone.setShadowTone(backgroundIsLight);
        updateBackgroundTexture();
        updateBackgroundButtons();
    };
    image.onerror = () => {
        URL.revokeObjectURL(url);
        if (loadId === backgroundLoadId) alert('背景图片加载失败，请换一张图片重试');
    };
    image.src = url;
}

backgroundBlackBtn.addEventListener('click', () => setSolidBackground('black'));
backgroundWhiteBtn.addEventListener('click', () => setSolidBackground('white'));
backgroundInput.addEventListener('change', () => {
    const file = backgroundInput.files?.[0];
    if (file) loadBackground(file);
    backgroundInput.value = '';
});

// ---------- 机型切换（三星 / iPhone） ----------
function setPhoneStyle(style: PhoneStyle): void {
    if (isExporting || phoneStyle === style) return;
    phoneStyle = style;
    galaxyBtn.classList.toggle('active', style === 'galaxy');
    iphoneBtn.classList.toggle('active', style === 'iphone');
    rebuildPhone();
    applyVideoTexture();
}

galaxyBtn.addEventListener('click', () => setPhoneStyle('galaxy'));
iphoneBtn.addEventListener('click', () => setPhoneStyle('iphone'));

// ---------- 轨道控制 ----------
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 6;
controls.maxDistance = 24;
controls.maxPolarAngle = Math.PI * 0.85;

// ---------- 画布比例（竖屏 9:16 / 宽屏 16:9） ----------
type AspectMode = 'portrait' | 'landscape';
let aspectMode: AspectMode = 'portrait';
let isExporting = false;

/** 输出分辨率 */
const EXPORT_SIZE: Record<AspectMode, { width: number; height: number }> = {
    portrait: {width: 1080, height: 1920},
    landscape: {width: 1920, height: 1080},
};

/** 按当前比例计算画布在窗口中的显示尺寸（上下留出标题栏和工具栏空间） */
function layout(): void {
    const availW = window.innerWidth - 48;
    const availH = window.innerHeight - 200;
    const ratio = aspectMode === 'portrait' ? 9 / 16 : 16 / 9;
    let w = availW;
    let h = w / ratio;
    if (h > availH) {
        h = availH;
        w = h * ratio;
    }
    container.style.width = `${Math.round(w)}px`;
    container.style.height = `${Math.round(h)}px`;

    if (!isExporting) {
        renderer.setSize(w, h);
        camera.aspect = ratio;
        camera.updateProjectionMatrix();
    }
    updateBackgroundTexture();
}

function setAspectMode(mode: AspectMode): void {
    if (isExporting) return;
    aspectMode = mode;
    portraitBtn.classList.toggle('active', mode === 'portrait');
    landscapeBtn.classList.toggle('active', mode === 'landscape');
    layout();
}

portraitBtn.addEventListener('click', () => setAspectMode('portrait'));
landscapeBtn.addEventListener('click', () => setAspectMode('landscape'));
window.addEventListener('resize', layout);

// ---------- 动画循环 ----------
let autoRotate = false; // 默认静止，需要展示机身时点「自动旋转」开启
const clock = new THREE.Clock();

function animate(): void {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    if (autoRotate) {
        phone.group.rotation.y += dt * 0.35;
    }
    controls.update();
    renderer.render(scene, camera);
}

// ---------- 音频：播放声音 + 为导出视频提供音轨 ----------
let audioCtx: AudioContext | null = null;
let audioDest: MediaStreamAudioDestinationNode | null = null;
let audioSource: MediaElementAudioSourceNode | null = null;

/**
 * 把视频元素接入 WebAudio：
 * source -> audioCtx.destination（喇叭出声）
 * source -> audioDest（MediaRecorder 录制音轨）
 */
function ensureAudioGraph(video: HTMLVideoElement): void {
    if (!audioCtx) audioCtx = new AudioContext();
    if (!audioDest) audioDest = audioCtx.createMediaStreamDestination();
    const ctx = audioCtx;
    const dest = audioDest;

    audioSource?.disconnect();
    audioSource = ctx.createMediaElementSource(video);
    audioSource.connect(ctx.destination);
    audioSource.connect(dest);
    if (ctx.state === 'suspended') {
        ctx.resume().catch((err) => console.warn('AudioContext 恢复失败', err));
    }
}

// ---------- 视频上屏 ----------
let currentVideo: HTMLVideoElement | null = null;
let currentObjectUrl: string | null = null;

function loadVideo(file: File): void {
    if (isExporting) return;
    if (!file.type.startsWith('video/')) {
        alert('请选择视频文件（mp4 / webm / mov 等浏览器支持的格式）');
        return;
    }

    // 清理上一个视频
    currentVideo?.pause();
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);

    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    currentVideo = video;
    currentObjectUrl = url;

    video.src = url;
    video.loop = true;
    video.playsInline = true;
    video.muted = false; // 默认有声播放
    ensureAudioGraph(video);

    video.addEventListener('loadedmetadata', () => {
        currentVideoAspect = video.videoWidth / video.videoHeight;
        rebuildPhone(); // 屏幕比例与视频正好匹配，无黑边、不裁切
        applyVideoTexture();
        video.play().catch((err) => {
            // 浏览器拦截有声自动播放时，降级为静音，用户点「声音开」即可恢复
            console.warn('有声自动播放被拦截，已降级为静音播放', err);
            video.muted = true;
            soundBtn.textContent = '声音关';
            video.play().catch((e) => console.warn(e));
            statusEl.textContent = '浏览器拦截了有声播放，点击「声音关」按钮开启声音';
            setTimeout(() => (statusEl.textContent = ''), 5000);
        });
        playBtn.disabled = false;
        playBtn.textContent = '暂停';
        soundBtn.disabled = false;
        soundBtn.textContent = video.muted ? '声音关' : '声音开';
        exportVideoBtn.disabled = false;
    });
    video.addEventListener('error', () => {
        alert('视频加载失败，可能是浏览器不支持该编码，建议用 H.264 编码的 mp4');
    });
}

videoInput.addEventListener('change', () => {
    const file = videoInput.files?.[0];
    if (file) loadVideo(file);
    videoInput.value = '';
});

// 拖拽视频文件到页面任意位置
app.addEventListener('dragover', (e) => {
    e.preventDefault();
    app.classList.add('dragover');
});
app.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) app.classList.remove('dragover');
});
app.addEventListener('drop', (e) => {
    e.preventDefault();
    app.classList.remove('dragover');
    const file = e.dataTransfer?.files[0];
    if (file) loadVideo(file);
});

// ---------- 工具栏：播放 / 声音 / 旋转 / 视角 ----------
playBtn.addEventListener('click', () => {
    if (!currentVideo || isExporting) return;
    if (currentVideo.paused) {
        currentVideo.play().catch((err) => console.warn(err));
        playBtn.textContent = '暂停';
    } else {
        currentVideo.pause();
        playBtn.textContent = '播放';
    }
});

soundBtn.addEventListener('click', () => {
    if (!currentVideo) return;
    currentVideo.muted = !currentVideo.muted;
    soundBtn.textContent = currentVideo.muted ? '声音关' : '声音开';
    if (!currentVideo.muted && audioCtx?.state === 'suspended') {
        audioCtx.resume().catch((err) => console.warn(err));
    }
});

rotateBtn.addEventListener('click', () => {
    autoRotate = !autoRotate;
    rotateBtn.classList.toggle('active', autoRotate);
});

resetBtn.addEventListener('click', () => {
    camera.position.copy(CAMERA_HOME);
    controls.target.set(0, 0, 0);
    phone.group.rotation.set(0, INITIAL_ROTATION_Y, 0);
});

// ---------- 导出 PNG ----------
exportBtn.addEventListener('click', () => {
    if (isExporting) return;
    renderer.render(scene, camera);
    const a = document.createElement('a');
    a.download = 'phone-mockup.png';
    a.href = renderer.domElement.toDataURL('image/png');
    a.click();
});

// ---------- 导出视频（画面 canvas + 音轨 WebAudio -> MediaRecorder） ----------
/** 优先 MP4（H.264+AAC），浏览器不支持时降级 WebM */
function pickSupportedMimeType(): { mimeType: string; extension: string } {
    const candidates: Array<{ mimeType: string; extension: string }> = [
        {mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4'},
        {mimeType: 'video/mp4', extension: 'mp4'},
        {mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm'},
        {mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm'},
        {mimeType: 'video/webm', extension: 'webm'},
    ];
    for (const c of candidates) {
        if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    }
    return {mimeType: '', extension: 'webm'};
}

let recorder: MediaRecorder | null = null;
let recordStream: MediaStream | null = null;
let recordChunks: Blob[] = [];
let recordExtension = 'mp4';
let progressTimer: number | undefined;

async function startExport(): Promise<void> {
    if (!currentVideo) return;
    const video = currentVideo;
    isExporting = true;

    const {mimeType, extension} = pickSupportedMimeType();
    recordExtension = extension;
    exportVideoBtn.textContent = '停止并保存';
    playBtn.disabled = true;
    soundBtn.disabled = true;

    // 切到输出分辨率（竖屏 1080x1920 / 宽屏 1920x1080），不改变页面 CSS 布局
    const {width: outW, height: outH} = EXPORT_SIZE[aspectMode];
    renderer.setPixelRatio(1);
    renderer.setSize(outW, outH, false);
    camera.aspect = outW / outH;
    camera.updateProjectionMatrix();
    updateBackgroundTexture();

    // 保证导出带声音：恢复音轨上下文并取消静音
    if (audioCtx?.state === 'suspended') await audioCtx.resume();
    video.muted = false;
    soundBtn.textContent = '声音开';

    // 一路流 = canvas 画面 + 视频音轨
    const stream = renderer.domElement.captureStream(30);
    recordStream = stream;
    audioDest?.stream.getAudioTracks().forEach((track) => stream.addTrack(track));

    try {
        recorder = new MediaRecorder(stream, {
            mimeType,
            videoBitsPerSecond: 14_000_000,
            audioBitsPerSecond: 192_000,
        });
    } catch (err) {
        console.warn('指定参数创建 MediaRecorder 失败，使用默认参数', err);
        recorder = new MediaRecorder(stream);
    }

    recordChunks = [];
    recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordChunks.push(e.data);
    };
    recorder.onstop = finishExport;

    // 从头完整录一遍源视频，播完自动停止
    video.loop = false;
    video.currentTime = 0;
    await video.play();
    recorder.start(250);
    video.addEventListener('ended', stopExport, {once: true});

    progressTimer = window.setInterval(() => {
        const total = Number.isFinite(video.duration) ? video.duration.toFixed(1) : '?';
        statusEl.textContent = `正在录制 ${video.currentTime.toFixed(1)}s / ${total}s · ${outW}×${outH} · 再次点击按钮可提前保存`;
    }, 200);
}

function stopExport(): void {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
}

function finishExport(): void {
    if (progressTimer) window.clearInterval(progressTimer);

    // 生成文件并下载
    const blob = new Blob(recordChunks, {type: recordChunks[0]?.type || 'video/webm'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `phone-mockup-${aspectMode}.${recordExtension}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);

    // 释放流与录制器
    recordStream?.getTracks().forEach((t) => t.stop());
    recordStream = null;
    recorder = null;
    recordChunks = [];

    // 恢复预览状态
    isExporting = false;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    layout();
    exportVideoBtn.textContent = recordExtension === 'mp4' ? '导出 MP4' : '导出视频 (WebM)';
    playBtn.disabled = false;
    soundBtn.disabled = false;

    if (currentVideo) {
        currentVideo.loop = true;
        currentVideo.currentTime = 0;
        currentVideo.play().catch((err) => console.warn(err));
        playBtn.textContent = '暂停';
    }

    const sizeMB = (blob.size / 1024 / 1024).toFixed(1);
    statusEl.textContent = `已导出 ${a.download}（${sizeMB} MB）${
        recordExtension === 'mp4' ? '' : ' · 当前浏览器不支持 MP4 封装，已用 WebM，可用剪映/ffmpeg 转 MP4'
    }`;
    setTimeout(() => (statusEl.textContent = ''), 8000);
}

exportVideoBtn.addEventListener('click', () => {
    if (isExporting) {
        stopExport();
    } else {
        startExport().catch((err) => {
            console.error(err);
            alert('导出失败：' + (err instanceof Error ? err.message : String(err)));
            isExporting = false;
            layout();
            exportVideoBtn.textContent = '导出 MP4';
            playBtn.disabled = false;
            soundBtn.disabled = false;
        });
    }
});

// ---------- 启动 ----------
exportVideoBtn.textContent =
    pickSupportedMimeType().extension === 'mp4' ? '导出 MP4' : '导出视频 (WebM)';
layout();
animate();