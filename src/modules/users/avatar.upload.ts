import multer from 'multer';
import type { RequestHandler } from 'express';
import { HttpError } from '../../utils/application-error';
import { MAX_AVATAR_BYTES } from './avatar.storage';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AVATAR_BYTES,
    files: 1,
    fields: 2,
    parts: 3,
    fieldSize: 1024,
  },
});

export const avatarUpload: RequestHandler = (request, response, next) => {
  upload.single('avatar')(request, response, (error: unknown) => {
    if (!error) {
      if (!request.file) {
        next(new HttpError(422, 'VALIDATION_ERROR', 'An avatar file is required.'));
        return;
      }
      next();
      return;
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      next(new HttpError(413, 'AVATAR_TOO_LARGE', 'Avatar must be 2 MB or smaller.'));
      return;
    }
    next(new HttpError(422, 'VALIDATION_ERROR', 'Avatar upload is invalid.'));
  });
};
