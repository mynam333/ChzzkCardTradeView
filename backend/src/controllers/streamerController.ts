import { settleStreamerCardDeletion } from '../services/cardDeletionSettlement';
import { formatCardDeletionCompensationBody } from '../services/cardDeletionCompensation';
import { createRealtimeNotification } from '../services/notificationDelivery';
import { clearDrawPoolCache, clearUserCardsInFlight } from './playController';
import { sendPushToUser } from './pushController';
import { Response } from 'express';
import { streamerRepository } from '../repositories';
import { getDbMode } from '../services/db';
import { resizeAndConvertToWebp, deleteLocalUploadByUrl } from '../services/imageService';
import { AuthenticatedRequest } from '../middlewares/admin';
import { IS_PRODUCTION } from '../config';
import fs from 'fs';
import path from 'path';
import { getUploadsDir } from '../services/storagePaths';

/**
 * 스트리머 본인이 등록한 특정 별(0~5성) 커스텀 카드 이미지를 삭제(초기화)
 */
export const deleteOwnCustomImage = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized', message: '인증 정보가 유효하지 않습니다.' });
  }
  const channel_id = String(req.body.channel_id || user.id);
  const star = Math.max(0, Math.min(5, parseInt(req.body.star, 10) || 0));

  const isOwner = user.id === channel_id || user.role === 'ADMIN';
  if (!isOwner) {
    return res.status(403).json({ error: 'Forbidden', message: '해당 스트리머 카드의 수정 권한이 없습니다.' });
  }

  try {
    const streamer = await streamerRepository.findById(channel_id);
    if (!streamer) {
      return res.status(404).json({ error: 'NotFound', message: '존재하지 않는 스트리머 채널입니다.' });
    }
    // 해당 슬롯의 기존 로컬 업로드 파일 정리 후 DB에서 제거
    const prevUrl = (streamer.custom_images && streamer.custom_images[star]) || (star === 0 ? streamer.custom_image_url : null);
    await streamerRepository.updateCustomImage(channel_id, null, star);
    deleteLocalUploadByUrl(prevUrl);
    return res.status(200).json({ message: `${star}성 카드 이미지가 삭제되었습니다.`, channel_id, star });
  } catch (err: any) {
    return res.status(500).json({ error: 'InternalServerError', message: '이미지 삭제 실패', details: IS_PRODUCTION ? undefined : err.message });
  }
};

/**
 * 스트리머 본인의 카드 커스텀 배경 이미지 업로드 핸들러
 */
export const uploadCustomImage = async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user;
  const { channel_id } = req.body; // 수정하고자 하는 스트리머 채널 ID
  const star = Math.max(0, Math.min(5, parseInt(req.body.star, 10) || 0)); // 0~5성 슬롯

  if (!user) {
    return res.status(401).json({ error: 'Unauthorized', message: '인증 정보가 유효하지 않습니다.' });
  }

  if (!channel_id) {
    return res.status(400).json({ error: 'BadRequest', message: '스트리머 채널 ID(channel_id)가 필요합니다.' });
  }

  // 스트리머 채널 정보 조회
  const streamer = await streamerRepository.findById(channel_id);
  if (!streamer) {
    return res.status(404).json({ error: 'NotFound', message: '존재하지 않는 스트리머 채널입니다.' });
  }

  // 본인 확인 (로컬 및 테스트 환경 편의를 위해, user.id가 channel_id와 같거나 user.id가 'admin_test_uid'인 경우 허용)
  // 실제 서비스 환경에서는 치지직 로그인 시 매핑된 채널 ID 세션값을 매칭 검증함
  const isOwner = user.id === channel_id || user.role === 'ADMIN';
  if (!isOwner) {
    return res.status(403).json({ error: 'Forbidden', message: '해당 스트리머 카드의 수정 권한이 없습니다.' });
  }

  // 이미지 변경 차단 상태 확인 (Ban Check)
  if (streamer.is_image_banned) {
    return res.status(403).json({
      error: 'ImageBanned',
      message: '관리자에 의해 커스텀 카드 이미지 수정 권한이 차단된 상태입니다. (치지직 프로필만 노출됩니다.)'
    });
  }

  // 업로드 파일 존재 검증
  if (!req.file) {
    return res.status(400).json({ error: 'BadRequest', message: '업로드할 이미지 파일이 누락되었습니다.' });
  }

  try {
    // 1. sharp 가공 파이프라인 (webp 포맷 및 최대 1280px 리사이즈)
    const webpBuffer = await resizeAndConvertToWebp(req.file.buffer);
    
    // 스트리머의 이름을 폴더명으로 지정하기 위해 안전한 폴더명 형태로 가공합니다.
    // 특수문자나 공백을 안전한 형태로 치환하거나 정리
    const safeStreamerName = streamer.name.replace(/[\/\\?%*:|"<>\s]/g, '_');
    
    // 스트리머명_channelId 형태의 폴더 생성
    const folderName = `${safeStreamerName}_${channel_id}`;
    const uploadDir = path.join(getUploadsDir(), folderName);
    
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const fileName = `custom_${star}_${Date.now()}.webp`;
    const filePath = path.join(uploadDir, fileName);
    fs.writeFileSync(filePath, webpBuffer);

    // 호스팅 경로 매핑 — 주소 변경 대비를 위해 상대 경로로만 저장
    const imageUrl = `/uploads/${folderName}/${encodeURIComponent(fileName)}`;

    // 3. 데이터베이스 정보 갱신 (해당 별 슬롯에 저장)
    // 같은 슬롯의 이전 로컬 업로드 파일은 교체되므로 삭제하여 디스크 누적(orphan) 방지
    const prevUrl = (streamer.custom_images && streamer.custom_images[star]) || (star === 0 ? streamer.custom_image_url : null);
    await streamerRepository.updateCustomImage(channel_id, imageUrl, star);
    if (prevUrl && prevUrl !== imageUrl) deleteLocalUploadByUrl(prevUrl);

    return res.status(200).json({
      message: `${star}성 스트리머 카드 이미지가 성공적으로 최적화 및 업로드되었습니다.`,
      channel_id,
      star,
      custom_image_url: imageUrl
    });
  } catch (err: any) {
    console.error('[StreamerController] 이미지 업로드 중 에러:', err);
    return res.status(500).json({
      error: 'InternalServerError',
      message: '서버 내부 문제로 인해 이미지 처리를 실패했습니다.',
      details: IS_PRODUCTION ? undefined : err.message
    });
  }
};

export const deleteOwnStreamerCard = async (req: AuthenticatedRequest, res: Response) => {
  const channelId = req.user?.id;
  if (!channelId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  if (req.body?.channel_id && req.body.channel_id !== channelId) {
    return res.status(403).json({ error: 'Forbidden', message: '본인 채널의 카드만 삭제할 수 있습니다.' });
  }
  try {
    const streamer = await streamerRepository.findById(channelId);
    if (!streamer) return res.status(404).json({ error: 'NotFound', message: '등록된 본인 카드가 없습니다.' });
    if (!req.body?.lifecycle_id || req.body.lifecycle_id !== streamer.lifecycle_id) {
      return res.status(409).json({ error: 'RegistrationChanged', message: '카드가 다시 등록되었습니다. 본인 카드를 다시 확인해 주세요.' });
    }
    const result = await settleStreamerCardDeletion(streamer, {
      preventReregistration: true, blockedBy: channelId, blockReason: '스트리머 본인 카드 삭제'
    });
    clearDrawPoolCache();
    for (const owner of result.users) {
      clearUserCardsInFlight(owner.user_id);
      const title = '보유 카드 삭제 및 보상 지급';
      const body = formatCardDeletionCompensationBody(streamer.name, owner);
      sendPushToUser(owner.user_id, title, body, '/inventory').catch(() => undefined);
      createRealtimeNotification({ user_id: owner.user_id, title, body, link: 'inventory' }).catch(() => undefined);
    }
    const { users, ...summary } = result;
    return res.status(200).json({ message: '본인 카드를 삭제했습니다.', ...summary });
  } catch (err: any) {
    if (err.message === 'STREAMER_LIFECYCLE_CHANGED') {
      return res.status(409).json({ error: 'RegistrationChanged', message: '카드가 다시 등록되었습니다. 본인 카드를 다시 확인해 주세요.' });
    }
    return res.status(500).json({ error: 'InternalServerError', message: '본인 카드 삭제 처리에 실패했습니다.' });
  }
};
