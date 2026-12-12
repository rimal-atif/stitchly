import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { imageUrl } from '../../services/api.js';
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_SIZE_MB } from '../../config/productOptions.js';

/**
 * Image picker with previews.
 * `images` is a list of:
 *   { kind: 'existing', path: '/uploads/...' }     — already saved on the server
 *   { kind: 'new', file: File, preview: 'blob:...' } — chosen now, uploaded when the form is saved
 */
function ImageUploader({ images, onChange, max = 6, error, label = 'Images' }) {
  const inputRef = useRef(null);
  const [localError, setLocalError] = useState('');
  const latest = useRef(images); // the images shown last (read when the component is removed)
  useEffect(() => {
    latest.current = images;
  });

  // Free preview memory when the component is removed
  useEffect(
    () => () => latest.current.forEach((img) => img.kind === 'new' && URL.revokeObjectURL(img.preview)),
    []
  );

  const handleFiles = (fileList) => {
    const files = Array.from(fileList || []);
    const accepted = [];
    const problems = [];

    files.forEach((file) => {
      if (!ALLOWED_IMAGE_TYPES.includes(file.type)) problems.push(`${file.name}: only JPEG, PNG or WebP`);
      else if (file.size > MAX_IMAGE_SIZE_MB * 1024 * 1024) problems.push(`${file.name}: larger than ${MAX_IMAGE_SIZE_MB} MB`);
      else accepted.push(file);
    });

    const space = max === 1 ? 1 : max - images.length;
    if (accepted.length > space) problems.push(`Only ${max} image${max === 1 ? '' : 's'} allowed`);

    const added = accepted.slice(0, Math.max(0, space)).map((file) => ({
      kind: 'new',
      file,
      preview: URL.createObjectURL(file),
    }));

    setLocalError(problems.join(' · '));
    if (added.length && max === 1) {
      // single-image mode: the new image replaces the old one
      images.forEach((img) => img.kind === 'new' && URL.revokeObjectURL(img.preview));
      onChange(added);
    } else if (added.length) {
      onChange([...images, ...added]);
    }
    if (inputRef.current) inputRef.current.value = '';
  };

  const removeAt = (index) => {
    const img = images[index];
    if (img.kind === 'new') URL.revokeObjectURL(img.preview);
    onChange(images.filter((_, i) => i !== index));
    setLocalError('');
  };

  const makeCover = (index) => {
    const next = [...images];
    const [img] = next.splice(index, 1);
    onChange([img, ...next]);
  };

  const canAdd = images.length < max || max === 1;
  const shownError = error || localError;

  return (
    <div className={`field ${shownError ? 'field--error' : ''}`}>
      <span className="field__label">{label}</span>
      <div className="uploader">
        {images.map((img, i) => (
          <figure key={img.kind === 'new' ? img.preview : img.path} className="uploader__item">
            <img src={img.kind === 'new' ? img.preview : imageUrl(img.path)} alt={`Image ${i + 1}`} />
            {i === 0 && max > 1 && <span className="uploader__cover">Cover</span>}
            {img.kind === 'new' && <span className="uploader__new">New</span>}
            <div className="uploader__actions">
              {i > 0 && (
                <button type="button" onClick={() => makeCover(i)} title="Make cover image">
                  Cover
                </button>
              )}
              <button type="button" onClick={() => removeAt(i)} aria-label={`Remove image ${i + 1}`}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          </figure>
        ))}

        {canAdd && (
          <button
            type="button"
            className="uploader__add"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFiles(e.dataTransfer.files);
            }}
          >
            <Icon name="upload" size={22} />
            <span>{images.length && max === 1 ? 'Replace image' : 'Add image'}</span>
            <small>JPEG, PNG, WebP · max {MAX_IMAGE_SIZE_MB} MB</small>
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={ALLOWED_IMAGE_TYPES.join(',')}
        multiple={max > 1}
        hidden
        onChange={(e) => handleFiles(e.target.files)}
      />
      {max > 1 && !shownError && (
        <p className="field__hint">
          {images.length}/{max} images. The first image is used as the cover.
        </p>
      )}
      {shownError && <p className="field__error">{shownError}</p>}
    </div>
  );
}

export default ImageUploader;
