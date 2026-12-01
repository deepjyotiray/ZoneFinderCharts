FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY charts_service charts_service
COPY web web
ENV CHARTS_HOST=0.0.0.0 CHARTS_DATA_DIR=/data
VOLUME /data
EXPOSE 8780
CMD ["python", "-m", "charts_service"]

