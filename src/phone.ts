import * as THREE from 'three';

/** 机身尺寸（高度固定，宽度随视频比例自适应） */
export const PHONE = {
    defaultAspect: 1080 / 2400, // 默认屏幕宽高比，按「成片v1.mp4」ffprobe 实测 1080x2400
    height: 6.75,
    depth: 0.36,
    screenInsetX: 0.1, // 左右边框（每侧 0.05，窄边）
    screenInsetY: 0.12, // 上下边框（每侧 0.06，与左右基本一致，紧凑）
};

export type PhoneStyle = 'galaxy' | 'iphone';

export interface CreatePhoneOptions {
    /** 视频宽高比：传入后机身宽度自适应，屏幕比例与视频完全一致（铺满、无黑边、不裁切） */
    videoAspect?: number;
    /** 机型风格：三星（居中小打孔、方正圆角、竖排三摄）/ iPhone（灵动岛、大圆角、三角三摄） */
    style?: PhoneStyle;
}

export interface PhoneModel {
    group: THREE.Group;
    /** 给屏幕换贴图；contentAspect 传入视频宽高比时按 contain 完整显示（留黑边，不裁切） */
    setScreenTexture: (texture: THREE.Texture, contentAspect?: number) => void;
    /** 浅色背景使用深色投影，深色背景使用低亮度灰色投影 */
    setShadowTone: (lightBackground: boolean) => void;
}

/** 圆角矩形 Shape（居中于原点） */
function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
    const x = -w / 2;
    const y = -h / 2;
    const s = new THREE.Shape();
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    s.lineTo(x + w, y + h - r);
    s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
    s.lineTo(x + r, y + h);
    s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
    s.lineTo(x, y + r);
    s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return s;
}

/** 平面圆角矩形，UV 归一化到 0~1（ShapeGeometry 默认 UV 是绝对坐标，贴视频必须重映射） */
function flatRoundedRect(w: number, h: number, r: number): THREE.ShapeGeometry {
    const geo = new THREE.ShapeGeometry(roundedRectShape(w, h, r), 48);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
        uv.setXY(i, (pos.getX(i) + w / 2) / w, (pos.getY(i) + h / 2) / h);
    }
    uv.needsUpdate = true;
    return geo;
}

/** 有厚度的圆角板：平面大圆角 + 厚度方向小倒角，z 轴居中 */
function slab(w: number, h: number, r: number, thickness: number, bevel: number): THREE.ExtrudeGeometry {
    const geo = new THREE.ExtrudeGeometry(roundedRectShape(w - 2 * bevel, h - 2 * bevel, r - bevel), {
        depth: thickness - 2 * bevel,
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 5,
        curveSegments: 48,
        steps: 1,
    });
    geo.translate(0, 0, -(thickness - 2 * bevel) / 2);
    return geo;
}

/** 默认占位屏：Canvas 画的渐变壁纸，未上传视频时也有好看的效果 */
function createPlaceholderTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 540;
    canvas.height = 1120;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 540, 1120);
    grad.addColorStop(0, '#5b7cfa');
    grad.addColorStop(0.5, '#8b5cf6');
    grad.addColorStop(1, '#d946ef');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 540, 1120);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.arc(420, 260, 240, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(90, 900, 300, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '600 44px sans-serif';
    ctx.fillText('3D Phone Studio', 270, 540);
    ctx.font = '28px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText('上传视频，即刻上屏', 270, 600);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

/** 圆角金属描边：只保留外圈，不遮挡屏幕内容 */
function roundedRectRing(w: number, h: number, r: number, border: number): THREE.ShapeGeometry {
    const shape = roundedRectShape(w, h, r);
    shape.holes.push(roundedRectShape(w - border * 2, h - border * 2, Math.max(0.01, r - border)));
    return new THREE.ShapeGeometry(shape, 48);
}

/** 柔和落影：宽阴影模拟环境遮挡，窄阴影让机身与地面保持贴合感 */
function createShadowTexture(w: number, h: number): THREE.CanvasTexture {
    const padding = 1;
    const scale = Math.min(128, 2048 / (w + padding * 2), 2048 / (h + padding * 2));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((w + padding * 2) * scale);
    canvas.height = Math.round((h + padding * 2) * scale);
    const ctx = canvas.getContext('2d')!;

    const drawShadow = (offsetX: number, offsetY: number, blur: number, alpha: number): void => {
        const x = (padding + offsetX) * scale;
        const y = (padding + offsetY) * scale;
        const width = w * scale;
        const height = h * scale;
        const radius = Math.min(w, h) * 0.09 * scale;
        ctx.filter = `blur(${blur * scale}px)`;
        ctx.fillStyle = `rgba(255,255,255,${alpha})`;
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, radius);
        ctx.fill();
    };

    // 黑底下使用极低亮度的中性灰呈现柔影，同时保留右重、下重的投射方向。
    drawShadow(0.24, 0.3, 0.38, 0.3);
    drawShadow(0.08, 0.1, 0.1, 0.18);
    ctx.filter = 'none';
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

/**
 * @param videoAspect 视频宽高比。传入后机身宽度自适应，使屏幕比例与视频完全一致：
 * 视频恰好铺满屏幕，两侧无黑边、不裁切，上下保留均匀边框。
 */
export function createPhone(options: CreatePhoneOptions = {}): PhoneModel {
    const {videoAspect, style = 'galaxy'} = options;
    const {height: H, depth: D, screenInsetX, screenInsetY} = PHONE;
    const R = style === 'galaxy' ? 0.28 : 0.52; // 机身圆角（视频外溢角由带孔面板遮挡，此处不受直角屏幕限制）
    const halfD = D / 2;
    const screenH = H - screenInsetY;
    const aspect = videoAspect && videoAspect > 0 ? videoAspect : PHONE.defaultAspect;
    const screenW = screenH * aspect;
    const W = screenW + screenInsetX; // 机身宽度 = 屏幕宽 + 两侧边框
    const group = new THREE.Group();

    // ---------- 材质 ----------
    const frameMat = new THREE.MeshStandardMaterial({
        color: 0x24262b, // 深灰金属边框，保留足够暗部以衬托边缘高光
        metalness: 1.0,
        roughness: 0.24,
        envMapIntensity: 1.6,
    });
    const backMat = new THREE.MeshPhysicalMaterial({
        color: 0x2b2d33,
        metalness: 0.55,
        roughness: 0.24,
        clearcoat: 1,
        clearcoatRoughness: 0.15,
    });
    const bezelMat = new THREE.MeshPhysicalMaterial({
        color: 0x050507,
        metalness: 0.4,
        roughness: 0.12,
        clearcoat: 1,
    });
    const screenMat = new THREE.MeshBasicMaterial({
        map: createPlaceholderTexture(),
        toneMapped: false, // 屏幕内容保持原始亮度，不受光照影响
    });

    // ---------- 柔和投影 / 机身 / 背板 ----------
    const shadow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: createShadowTexture(W, H),
        color: 0x858b96,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        toneMapped: false,
    }));
    shadow.position.set(0.08, -0.08, -halfD - 0.3);
    shadow.scale.set(W + 2, H + 2, 1);
    group.add(shadow);

    const frame = new THREE.Mesh(slab(W, H, R, D, 0.05), frameMat);
    frame.castShadow = true;
    group.add(frame);

    const back = new THREE.Mesh(slab(W - 0.1, H - 0.1, R - 0.05, 0.08, 0.025), backMat);
    back.position.z = -halfD + 0.01;
    back.castShadow = true;
    group.add(back);

    // ---------- 正面：屏幕/视频 -> 带孔面板 -> 玻璃反光 ----------

    // 屏幕底层：圆角与机身同心（R-0.05），四角沿机身弧度收边，不会露出尖角
    const screen = new THREE.Mesh(flatRoundedRect(screenW, screenH, R - 0.05), screenMat);
    screen.position.z = halfD + 0.005;
    group.add(screen);

    // 视频层：独立圆角平面，按 contain 完整显示视频，不裁切任何内容
    const videoMat = new THREE.MeshBasicMaterial({toneMapped: false});
    const videoMesh = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
        new THREE.PlaneGeometry(1, 1),
        videoMat,
    );
    videoMesh.position.z = halfD + 0.007;
    videoMesh.visible = false;
    group.add(videoMesh);

    // 带圆角窗口的正面面板：视频保持直角完整渲染，超出机身圆角轮廓的四角被面板盖住
    const panelShape = roundedRectShape(W - 0.04, H - 0.04, R - 0.02);
    panelShape.holes.push(roundedRectShape(screenW, screenH, R - 0.05)); // 屏幕窗口，与机身圆角同心
    const coverPanel = new THREE.Mesh(new THREE.ShapeGeometry(panelShape, 48), bezelMat);
    coverPanel.position.z = halfD + 0.008; // 视频层之上、玻璃反光之下
    group.add(coverPanel);

    const glass = new THREE.Mesh(
        flatRoundedRect(W - 0.04, H - 0.04, R - 0.02),
        new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.1,
            metalness: 0.7,
            roughness: 0.04,
            clearcoat: 1,
            envMapIntensity: 1.4, // 环境反射高光
            depthWrite: false,
        }),
    );
    glass.position.z = halfD + 0.009;
    group.add(glass);

    // 抛光金属外圈：窄而连续的轮廓高光，正对屏幕时也能看见
    const polishedRim = new THREE.Mesh(
        roundedRectRing(W - 0.008, H - 0.008, Math.max(0.01, R - 0.004), 0.026),
        new THREE.MeshPhysicalMaterial({
            color: 0x8d9097,
            metalness: 1,
            roughness: 0.18,
            clearcoat: 1,
            clearcoatRoughness: 0.08,
            envMapIntensity: 2.2,
        }),
    );
    polishedRim.position.z = halfD + 0.011;
    group.add(polishedRim);

    // ---------- 前摄 ----------
    if (style === 'galaxy') {
        // 三星：居中小打孔，几乎不遮挡屏幕内容，顶部干净自然
        const hole = new THREE.Mesh(
            new THREE.CircleGeometry(0.055, 32),
            new THREE.MeshBasicMaterial({color: 0x000000, toneMapped: false}),
        );
        hole.position.set(0, H / 2 - 0.17, halfD + 0.012);
        group.add(hole);

        const holeLens = new THREE.Mesh(
            new THREE.CircleGeometry(0.024, 24),
            new THREE.MeshBasicMaterial({color: 0x1a2440, toneMapped: false}),
        );
        holeLens.position.set(0, H / 2 - 0.17, halfD + 0.013);
        group.add(holeLens);
    } else {
        // iPhone：灵动岛 + 前摄
        const island = new THREE.Mesh(
            flatRoundedRect(0.82, 0.23, 0.115),
            new THREE.MeshBasicMaterial({color: 0x000000, toneMapped: false}),
        );
        island.position.set(0, H / 2 - 0.28, halfD + 0.012);
        group.add(island);

        const selfie = new THREE.Mesh(
            new THREE.CircleGeometry(0.042, 24),
            new THREE.MeshBasicMaterial({color: 0x141b2e, toneMapped: false}),
        );
        selfie.position.set(0.24, H / 2 - 0.28, halfD + 0.013);
        group.add(selfie);
    }

    // ---------- 背面摄像头 ----------
    const lensBarrelMat = new THREE.MeshStandardMaterial({
        color: 0x1c1c20,
        metalness: 1,
        roughness: 0.3,
    });
    const lensGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0x0a1020,
        metalness: 0.9,
        roughness: 0.05,
        clearcoat: 1,
    });

    /** 单颗镜头：金属外圈 + 镜片 + 反光点 */
    function addLens(parent: THREE.Object3D, x: number, y: number, z: number, radius: number): void {
        const barrel = new THREE.Mesh(
            new THREE.CylinderGeometry(radius, radius + 0.02, 0.14, 48),
            lensBarrelMat,
        );
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(x, y, z);
        parent.add(barrel);

        const lens = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.78, 48), lensGlassMat);
        lens.rotation.y = Math.PI; // 朝向 -z
        lens.position.set(x, y, z - 0.072);
        parent.add(lens);

        const inner = new THREE.Mesh(
            new THREE.CircleGeometry(radius * 0.32, 32),
            new THREE.MeshBasicMaterial({color: 0x1c2f57, toneMapped: false}),
        );
        inner.rotation.y = Math.PI;
        inner.position.set(x, y, z - 0.074);
        parent.add(inner);
    }

    if (style === 'galaxy') {
        // 三星：左上角竖排三颗独立镜头（无模组底座），右侧小闪光灯
        const camX = -W / 2 + 0.42;
        const camZ = -halfD - 0.08;
        for (let i = 0; i < 3; i++) {
            addLens(group, camX, H / 2 - 0.5 - i * 0.78, camZ, 0.27);
        }

        const flash = new THREE.Mesh(
            new THREE.CircleGeometry(0.075, 24),
            new THREE.MeshStandardMaterial({color: 0xf5e9c8, emissive: 0x554a2a, roughness: 0.4}),
        );
        flash.rotation.y = Math.PI;
        flash.position.set(camX + 0.5, H / 2 - 0.5, -halfD - 0.005);
        group.add(flash);
    } else {
        // iPhone：圆角模组底座 + 三角三摄 + 闪光灯 + LiDAR
        const camGroup = new THREE.Group();
        camGroup.position.set(-W / 2 + 0.28 + 0.75, H / 2 - 0.28 - 0.75, -halfD - 0.03);
        group.add(camGroup);

        const plateau = new THREE.Mesh(
            slab(1.5, 1.5, 0.42, 0.1, 0.03),
            new THREE.MeshPhysicalMaterial({
                color: 0x36393f,
                metalness: 0.55,
                roughness: 0.28,
                clearcoat: 1,
            }),
        );
        plateau.castShadow = true;
        camGroup.add(plateau);

        const lensPositions: Array<[number, number]> = [
            [-0.36, 0.36],
            [-0.36, -0.36],
            [0.36, 0],
        ];
        for (const [lx, ly] of lensPositions) {
            addLens(camGroup, lx, ly, -0.1, 0.32);
        }

        const flash = new THREE.Mesh(
            new THREE.CircleGeometry(0.1, 24),
            new THREE.MeshStandardMaterial({color: 0xf5e9c8, emissive: 0x554a2a, roughness: 0.4}),
        );
        flash.rotation.y = Math.PI;
        flash.position.set(0.38, 0.45, -0.085);
        camGroup.add(flash);

        const lidar = new THREE.Mesh(
            new THREE.CircleGeometry(0.07, 24),
            new THREE.MeshBasicMaterial({color: 0x0a0a0c}),
        );
        lidar.rotation.y = Math.PI;
        lidar.position.set(0.38, -0.45, -0.085);
        camGroup.add(lidar);
    }

    // ---------- 侧边按键 ----------
    const buttonMat = frameMat;
    if (style === 'galaxy') {
        // 三星：音量条与电源键都在右侧
        const volume = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.7, 0.14), buttonMat);
        volume.position.set(W / 2 + 0.005, 1.45, 0);
        group.add(volume);

        const power = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.42, 0.14), buttonMat);
        power.position.set(W / 2 + 0.005, 0.62, 0);
        group.add(power);
    } else {
        // iPhone：左侧音量 +/- 与静音键，右侧电源键
        const powerBtn = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.62, 0.14), buttonMat);
        powerBtn.position.set(W / 2 + 0.005, 0.75, 0);
        group.add(powerBtn);

        const volumeUp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.4, 0.14), buttonMat);
        volumeUp.position.set(-W / 2 - 0.005, 1.1, 0);
        group.add(volumeUp);

        const volumeDown = volumeUp.clone();
        volumeDown.position.y = 0.55;
        group.add(volumeDown);

        const muteBtn = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.2, 0.1), buttonMat);
        muteBtn.position.set(-W / 2 - 0.005, 1.66, 0);
        group.add(muteBtn);
    }

    // ---------- 屏幕贴图接口 ----------
    function setScreenTexture(texture: THREE.Texture, contentAspect?: number): void {
        const old = videoMat.map;
        texture.colorSpace = THREE.SRGBColorSpace;
        videoMat.map = texture;
        videoMat.needsUpdate = true;

        // 底层切换为纯黑（占位壁纸使命完成）
        if (screenMat.map) {
            screenMat.map.dispose();
            screenMat.map = null;
            screenMat.color.set(0x000000);
            screenMat.needsUpdate = true;
        }

        // contain：视频完整显示、不变形；比例差异处留黑边，状态栏等内容不会被裁掉
        let dispW = screenW;
        let dispH = screenH;
        if (contentAspect && contentAspect > 0) {
            const screenAspect = screenW / screenH;
            if (contentAspect > screenAspect) {
                // 视频更宽：宽度铺满，上下留黑
                dispH = screenW / contentAspect;
            } else {
                // 视频更高：高度铺满，左右留黑
                dispW = screenH * contentAspect;
            }
        }

        // 视频显示区域与机身圆角同心（R-0.05）：四角沿机身弧度收边，彻底消除外溢尖角
        videoMesh.geometry.dispose();
        videoMesh.geometry = flatRoundedRect(dispW, dispH, Math.min(R - 0.05, dispW / 2, dispH / 2));
        videoMesh.visible = true;

        old?.dispose();
    }

    function setShadowTone(lightBackground: boolean): void {
        shadow.material.color.set(lightBackground ? 0x000000 : 0x858b96);
        shadow.material.opacity = lightBackground ? 0.56 : 0.48;
    }

    return {group, setScreenTexture, setShadowTone};
}